import {
  models,
  type HistoryDay,
  type Model,
  type Metrics,
  type Night,
  type PredictionPage,
  type Projection,
} from '../../app/predictions/types'
import { telemetrySql as sql } from '../db'

import { addDays, clock, evening, hour, localDay, minute } from './clock'
import type { Prediction } from './decision'
import { forecastMetrics } from './evaluation'
import { projectNight, type Preview } from './preview'
import { sufficientCoverage } from './quality'
import type { Measured } from './telemetry'

export function calendar(now: number) {
  const today = localDay(now)
  const first = now < evening(today) ? today : addDays(today, 1)
  const start = evening(first)
  const nights: Night[] = Array.from({ length: 3 }, (_, i) => {
    const date = addDays(first, i)
    const morning = clock(evening(date)).slots.indexOf(7 * 12) / 3
    return { date, morning, plans: {} }
  })
  const history: HistoryDay[] = Array.from({ length: 30 }, (_, i) => ({
    date: addDays(first, i - 30),
    measured: null,
    forecasts: {},
  }))
  return { start, nights, history }
}

async function setting(now: number) {
  const rows = await sql<{ value: number }[]>`
    SELECT DISTINCT ON (device_id) value FROM public.metrics
    WHERE register_address=273 AND device_id BETWEEN 1 AND 4
      AND time > ${now - 3 * minute} AND time <= ${now}
    ORDER BY device_id,time DESC
  `
  const target = rows[0]?.value
  return rows.length === 4 &&
    target >= 20 &&
    target <= 100 &&
    rows.every((r) => r.value === target)
    ? target
    : null
}

async function current(day: string) {
  // Raw telemetry, model inputs and unselected target paths stay server-side.
  return sql<
    { previews: Preview[]; ready: boolean; official: Partial<Record<Model, Projection>> }[]
  >`
    SELECT EXISTS (SELECT FROM public.predictions WHERE kind='site') AS ready,
      (SELECT jsonb_agg(data) FROM (
        SELECT DISTINCT ON (data->>'model') data FROM public.predictions
        WHERE kind='preview' AND delivery=${day}
        ORDER BY data->>'model',recorded_at DESC
      ) latest) AS previews,
      (SELECT jsonb_object_agg(source, data->'display') FROM public.predictions
        WHERE kind='forecast' AND delivery=${day} AND data ? 'display') AS official
  `
}

interface Comparison {
  date: string
  display: HistoryDay | null
  replay: Partial<Record<Model, Prediction>> | null
  target: number | null
  actual: Pick<Measured, 'coverage' | 'min_soc' | 'solar' | 'home'> | null
  reason: string | null
  live: HistoryDay['forecasts'] | null
}

async function comparisons(first: string, last: string) {
  // A day may have an issued forecast before settlement or without a usable
  // outcome. Read archived profiles only when no compact display was saved.
  return sql<Comparison[]>`
    SELECT delivery::text AS date, data->'display' AS display,
      CASE WHEN NOT (data ? 'display') THEN data->'replay'->'predictions' END AS replay,
      data->'manual'->'target' AS target,
      CASE WHEN data->'score'->>'status'='invalid' THEN data->'actual' END AS actual,
      data->>'reason' AS reason, live
    FROM (
      SELECT delivery, data FROM public.predictions
      WHERE kind='evaluation' AND delivery BETWEEN ${first} AND ${last}
    ) evaluations
    FULL JOIN (
      SELECT delivery, jsonb_object_agg(source, (data->'display') - 'curve') AS live
      FROM public.predictions
      WHERE kind='forecast' AND delivery BETWEEN ${first} AND ${last}
        AND data->>'status'='ready' AND data->'display'->>'status'='official'
        AND recorded_at < (delivery - 1 + time '23:00') AT TIME ZONE 'America/New_York'
      GROUP BY delivery
    ) forecasts USING (delivery)
    WHERE (delivery + time '23:00') AT TIME ZONE 'America/New_York' <= now()
  `
}

function comparisonDay(row: Comparison): HistoryDay {
  if (row.display) return publicHistory(row.display)

  const { actual, date, reason } = row
  const day = publicHistory({
    date,
    forecasts: row.live ?? forecastMetrics(row.replay ?? {}),
    measured: null,
  })
  if (!reason) return day

  // An outage or a missing boundary SOC can prevent simulation even with
  // good energy readings. Never sum partial days or count partial lows as pairs.
  const { slots } = clock(evening(addDays(date, -1)))
  const covered = actual && sufficientCoverage(actual.coverage, slots.length)

  function total(values: number[] | undefined) {
    return covered && values?.length === slots.length && values.every(Number.isFinite)
      ? values.reduce((sum, v) => sum + v, 0)
      : null
  }

  const observed = actual?.min_soc.filter(Number.isFinite)
  const minimum = reason !== 'SOC' && observed?.length ? Math.min(...observed) : null
  if (!covered || observed?.length !== slots.length) day.incomplete = true
  day.measured = {
    solar: total(actual?.solar),
    home: total(actual?.home),
    minimum,
    target: typeof row.target === 'number' ? row.target : null,
  }
  return day
}

// Forecasts and previews are immutable. Keep only the most recent pairing
// per model, so a restart costs at most one recalculation per model.
const chains = new Map<Model, { key: string; plans: Projection[] }>()

function afterFreeze(nights: Night[], official: Projection, preview: Preview) {
  let initial = official.curve.at(-1)!
  const key = [
    nights[0].date,
    official.asOf,
    official.target,
    initial,
    preview.asOf,
    preview.run,
    preview.fetched,
  ].join('/')
  const cached = chains.get(preview.model)
  if (cached?.key === key) return cached.plans

  const plans = [official]
  for (let i = 1; i < nights.length; i++) {
    const next = preview.plans[i]
    const inputs = preview.later?.[i - 1]
    if (!next || !inputs) break
    const plan = projectNight(evening(nights[i].date), initial, inputs, next.asOf, next.status)
    plans.push(plan)
    initial = plan.curve.at(-1)!
  }

  chains.set(preview.model, { key, plans })
  return plans
}

export function applyPlans(
  now: number,
  nights: Night[],
  previews: Preview[],
  official: Partial<Record<Model, Projection>>,
) {
  for (const model of models) {
    const preview = previews.find(
      (p) => p.model === model && p.asOf <= now && now - p.asOf <= 4 * hour,
    )
    const frozen = official[model]
    const plans = frozen && preview ? afterFreeze(nights, frozen, preview) : preview?.plans
    for (const [i, night] of nights.entries()) {
      const p = i === 0 && frozen ? frozen : plans?.[i]
      if (!p) break
      const { target, solar, home, minimum, asOf, status, curve } = p
      night.plans[model] = { target, solar, home, minimum, asOf, status, curve }
    }
  }
}

// This view is public. Do not spread database objects, even from a display row.
export function publicHistory(record: HistoryDay): HistoryDay {
  const { date, measured } = record
  const forecasts: HistoryDay['forecasts'] = {}
  for (const model of models) {
    const plan: Metrics | undefined = record.forecasts[model]
    if (!plan) continue
    const { solar, home, target, minimum } = plan
    forecasts[model] = { solar, home, target, minimum }
  }
  if (!measured) return { date, measured: null, forecasts }
  const { solar, home, target, minimum } = measured
  return { date, measured: { solar, home, target, minimum }, forecasts }
}

export async function predictions(now = Date.now()): Promise<PredictionPage> {
  const { start, nights, history } = calendar(now)
  const empty = { now, nights, history, configured: null }
  try {
    const [[data], configured, rows] = await Promise.all([
      current(clock(start).day),
      setting(now).catch(() => null),
      comparisons(history[0].date, history[29].date),
    ])
    if (!data.ready) return { ...empty, state: 'configuration' }
    applyPlans(now, nights, data.previews ?? [], data.official ?? {})
    for (const day of history) {
      const record = rows.find((r) => r.date === day.date)
      if (record) Object.assign(day, comparisonDay(record))
    }
    const state = Object.keys(nights[0].plans).length
      ? 'active'
      : data.previews?.length
        ? 'unavailable'
        : 'pending'
    return { now, nights, history, configured, state }
  } catch {
    return { ...empty, state: 'unavailable' }
  }
}
