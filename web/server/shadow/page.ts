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
import { projection, type Preview } from './preview'
import { evaluate } from './dispatch'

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

async function comparisons(first: string, last: string) {
  return sql<{ date: string; display: HistoryDay }[]>`
    SELECT delivery::text AS date, data->'display' AS display FROM public.predictions
    WHERE kind='evaluation' AND delivery BETWEEN ${first} AND ${last}
      AND data->'score'->>'status'='complete' AND (delivery + time '23:00') AT TIME ZONE 'America/New_York' <= now()
      AND data ? 'display'
  `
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
    nights.forEach((night, i) => {
      let p = (i === 0 ? official[model] : undefined) ?? preview?.plans[i]
      if (!p) return
      // During the last five minutes evening one may have a newly frozen
      // plan. Carry its end through the two existing tentative profiles.
      if (i && official[model]) {
        const inputs = preview?.later?.[i - 1]
        const initial = nights[i - 1].plans[model]?.curve.at(-1)
        if (!inputs || initial === undefined) return
        const start = evening(night.date)
        const { solar, home } = inputs
        const { low } = evaluate(start, solar, home, initial)
        p = projection(start, solar, home, initial, low, p.asOf, p.status)
      }
      const { target, solar, home, minimum, asOf, status, curve } = p
      night.plans[model] = { target, solar, home, minimum, asOf, status, curve }
    })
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
      const record = rows.find((r) => r.date === day.date)?.display
      if (record) Object.assign(day, publicHistory(record))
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
