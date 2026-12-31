import { models, type HistoryDay } from '../../app/predictions/types'

import { clock } from './clock'
import { evaluate, inventory, prices } from './dispatch'
import type { Prediction } from './issue'
import type { Measured } from './telemetry'
import { sources, type Source } from './types'

// Frozen before collection. This labels variable daylight production, not a
// measured cloud observation. No provider participates in its definition.
function variability(solar: number[]) {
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

export function comparison(
  actual: Measured,
  soc: number,
  target: number | null,
  forecasts: Partial<Record<Source, Prediction>>,
) {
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

  const weather: Record<string, unknown> = {}
  for (const source of sources) {
    const p = forecasts[source]
    if (!p || p.status === 'unavailable') continue
    weather[source] = {
      status: p.status,
      solar: errors(p.profile.solar, solar),
      home: errors(p.profile.home, home),
      low: action(p.plan.low),
      high: action(p.plan.high),
    }
  }

  const score = {
    day: clock(start).day,
    status: Object.keys(weather).length ? 'complete' : 'missed',
    ...variability(solar),
    measured,
    weather,
    best: action(paths.low),
    manual: target === null ? null : action(target),
    provisional_rates: paths.provisional_rates,
  }
  const display: HistoryDay = {
    date: score.day,
    measured: { solar: sum(solar), home: sum(home), minimum: measured.min_soc, target },
    forecasts: forecastMetrics(forecasts),
  }
  return { score, display }
}

export function forecastMetrics(forecasts: Partial<Record<Source, Prediction>>) {
  const metrics: HistoryDay['forecasts'] = {}
  for (const source of models) {
    const f = forecasts[source]
    if (!f || f.status !== 'ready') continue
    const target = f.plan.low
    metrics[source] = {
      solar: sum(f.profile.solar),
      home: sum(f.profile.home),
      minimum: f.plan.options[target - 20].min_soc,
      target,
    }
  }

  return metrics
}
