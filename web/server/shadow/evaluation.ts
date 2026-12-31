import type { HistoryDay, Metrics } from '../../app/predictions/types'

import { clock } from './clock.ts'
import { evaluate, inventory, prices, type Outcome } from './dispatch.ts'
import type { Prediction } from './decision'
import type { Measured } from './telemetry'
import { sources, providers, type Source } from './types.ts'

type Decision = Outcome & { penalty: number }
type ErrorSummary = ReturnType<typeof errors>
interface Score {
  status: 'ready' | 'provisional' | 'unavailable'
  solar?: ErrorSummary
  home?: ErrorSummary
  low?: Decision
  high?: Decision
}

export interface Settlement {
  day: string
  status: 'complete' | 'invalid' | 'missed'
  partly_cloudy?: boolean
  provisional_rates?: boolean
  measured?: Omit<Outcome, 'target'>
  manual?: Decision | null
  best?: Decision
  weather?: Partial<Record<Source, Score>>
}

// Frozen before collection. This labels variable daylight production, not a
// measured cloud observation. No provider participates in its definition.
export function variability(solar: number[]) {
  let rises = 0,
    falls = 0
  for (let i = 1; i < solar.length; i++) {
    if (Math.max(solar[i], solar[i - 1]) * 12 < 5) continue
    const delta = (solar[i] - solar[i - 1]) * 12
    if (delta >= 4) rises++
    if (delta <= -4) falls++
  }
  return { rises, falls, partly_cloudy: Math.min(rises, falls) >= 3 }
}

function sum(values: number[]) {
  return values.reduce((a, b) => a + b, 0)
}

function errors(predicted: number[], observed: number[]) {
  const diff = predicted.map((p, i) => p - observed[i])
  const center = (v: number[]) => sum(v.map((kwh, i) => kwh * i * 5)) / sum(v)
  return {
    error: sum(diff),
    mae_kw: (12 * sum(diff.map(Math.abs))) / diff.length,
    timing_min:
      sum(predicted) > 0 && sum(observed) > 0 ? center(predicted) - center(observed) : null,
  }
}

export function score(
  actual: Measured,
  soc: number,
  target: number | null,
  forecasts: Partial<Record<Source, Prediction>>,
): Settlement {
  const { start, solar, home } = actual
  const paths = evaluate(start, solar, home, soc)
  const best = Math.min(...paths.options.map((row) => row.cost))
  function action(n: number) {
    const row = paths.options[n - 20]
    return { ...row, penalty: Math.max(0, row.cost - best) }
  }

  const rates = prices(start)
  const charges = sum(actual.imported.map((v, i) => v * rates[i]))
  const end = actual.soc1.at(-1)!
  const adjustment = inventory(soc, end, start)
  const measured = {
    charges,
    inventory: adjustment,
    cost: charges + adjustment,
    imports: sum(actual.imported),
    exports: sum(actual.exported),
    min_soc: Math.min(soc, ...actual.min_soc),
    below30_h: sum(actual.below30_h),
    end_soc: end,
  }

  const weather: Partial<Record<Source, Score>> = {}
  let complete = false
  for (const key of sources) {
    const p = forecasts[key]
    if (!p || p.status === 'unavailable') continue
    complete = true
    weather[key] = {
      status: p.status,
      solar: errors(p.profile.solar, solar),
      home: errors(p.profile.home, home),
      low: action(p.plan.low),
      high: action(p.plan.high),
    }
  }

  return {
    day: clock(start).day,
    status: complete ? 'complete' : 'missed',
    ...variability(solar),
    measured,
    weather,
    best: action(paths.low),
    manual: target === null ? null : action(target),
    provisional_rates: paths.provisional_rates,
  }
}

function totals(solar: number[], home: number[], minimum: number): Omit<Metrics, 'target'> {
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
  return { solar: sum(solar), home: sum(home), minimum }
}

export function forecastMetrics(forecasts: Partial<Record<Source, Prediction>>) {
  const metrics: HistoryDay['forecasts'] = {}
  for (const source of providers) {
    const f = forecasts[source]
    if (!f || f.status !== 'ready') continue
    const target = f.plan.low
    metrics[source] = {
      ...totals(f.profile.solar, f.profile.home, f.plan.options[target - 20].min_soc),
      target,
    }
  }

  return metrics
}

export function comparison(
  actual: Measured,
  startSoc: number,
  target: number | null,
  forecasts: Partial<Record<Source, Prediction>>,
) {
  const result = score(actual, startSoc, target, forecasts)
  const display: HistoryDay = {
    date: result.day,
    measured: {
      ...totals(actual.solar, actual.home, result.measured!.min_soc),
      target,
    },
    forecasts: forecastMetrics(forecasts),
  }
  return { score: result, display }
}
