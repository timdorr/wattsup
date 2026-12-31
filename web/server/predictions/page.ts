import {
  models,
  type HistoryDay,
  type Model,
  type Night,
  type PredictionPage,
  type Projection,
} from '../../app/predictions/types'
import { telemetrySql as sql } from '../db'

import { addDays, clock, evening, hour, localDay, minute, nextEvening } from './clock'
import type { Prediction } from './issue'
import { forecastMetrics } from './evaluation'
import {
  interpolatedEnergy,
  pendingTotals,
  sufficientCoverage,
  type Measured,
} from './telemetry'

function calendar(now: number) {
  const start = nextEvening(now)
  const first = localDay(start)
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

type Plans = Partial<Record<Model, Projection[]>>

async function current(day: string) {
  // Read only the chart projections. Forecast inputs stay on the scheduler side.
  return sql<{ ready: boolean; previews: Plans | null; official: Plans | null }[]>`
    SELECT EXISTS (SELECT FROM public.predictions WHERE kind='site') AS ready,
      (SELECT jsonb_object_agg(model,plans) FROM (
        SELECT DISTINCT ON (data->>'model') data->>'model' AS model, data->'plans' AS plans
        FROM public.predictions WHERE kind='preview' AND delivery=${day}
        ORDER BY data->>'model',recorded_at DESC
      ) latest) AS previews,
      (SELECT jsonb_object_agg(source, jsonb_build_array(data->'display') || coalesce(data->'later', '[]'))
        FROM public.predictions WHERE kind='forecast' AND delivery=${day} AND data ? 'display') AS official
  `
}

interface Comparison {
  date: string
  display: HistoryDay | null
  replay: Partial<Record<Model, Prediction>> | null
  target: number | null
  actual: Measured | null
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
  const { actual, date, display, reason } = row
  const day: HistoryDay = { date, forecasts: {}, measured: null }
  // Only allow public fields, even for archived rows with a saved display.
  const forecasts = display?.forecasts ?? row.live ?? forecastMetrics(row.replay ?? {})
  for (const model of models) {
    const plan = forecasts[model]
    if (!plan) continue
    const { solar, home, target, minimum } = plan
    day.forecasts[model] = { solar, home, target, minimum }
  }
  if (display?.measured) {
    const { solar, home, target, minimum } = display.measured
    day.measured = { solar, home, target, minimum }
  }
  if (display || !reason) return day
  const start = evening(addDays(date, -1))
  const target = typeof row.target === 'number' ? row.target : null
  const estimate = actual && interpolatedEnergy(actual, start, reason)
  if (estimate) {
    day.interpolated = true
    day.incomplete = true
    day.measured = { ...estimate, target }
    return day
  }

  // An outage or a missing boundary SOC can prevent simulation even with
  // good energy readings. Never sum partial days or count partial lows as pairs.
  const { slots } = clock(start)
  const covered = actual && sufficientCoverage(actual.coverage, slots.length)

  function total(values: number[] | undefined) {
    return covered &&
      values?.length === slots.length &&
      values.every((v) => Number.isFinite(v) && v >= 0)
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
    target,
  }
  return day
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
    for (const model of models) {
      const plans = data.official?.[model] ?? data.previews?.[model]
      for (const [i, night] of nights.entries()) {
        const plan = plans?.[i]
        if (!plan || plan.asOf > now || now - plan.asOf > 4 * hour) break
        const { target, solar, home, minimum, asOf, status, curve } = plan
        night.plans[model] = { target, solar, home, minimum, asOf, status, curve }
      }
    }
    for (const day of history) {
      const record = rows.find((r) => r.date === day.date)
      if (record) Object.assign(day, comparisonDay(record))
      const pending = pendingTotals.get(day.date)
      if (!day.measured && pending) {
        day.measured = pending
        day.interpolated = true
        day.incomplete = true
      }
    }
    const state = Object.keys(nights[0].plans).length
      ? 'active'
      : data.previews
        ? 'unavailable'
        : 'pending'
    return { now, nights, history, configured, state }
  } catch {
    return { ...empty, state: 'unavailable' }
  }
}
