import { setImmediate as yieldLoop } from 'node:timers/promises'

import { models, type Model, type Projection } from '../../app/predictions/types'

import { addDays, clock, evening, hour, localDay, minute } from './clock'
import { evaluate, toEvening } from './dispatch'
import { profile, type Training } from './profiles'
import type { Site } from './solar'
import * as store from './store'
import { snapshot } from './telemetry'
import type { Energy } from './types'
import { latest } from './weather'

export interface Preview {
  model: Model
  asOf: number
  plans: (Projection | null)[]
  later?: Energy[]
  run: number | null
  fetched?: number
  published?: number | null
  failures: string[]
}

// Previews and the frozen forecast use the same one-day decision and tie rule.
export function projectNight(
  start: number,
  initial: number,
  { solar, home }: Energy,
  status: Projection['status'],
  asOf?: number,
) {
  const { curve, ...plan } = evaluate(start, solar, home, initial)
  const display: Projection = {
    asOf: asOf ?? Date.now(),
    status,
    curve,
    target: plan.low,
    minimum: plan.options[plan.low - 20].min_soc,
    solar: solar.reduce((sum, v) => sum + v, 0),
    home: home.reduce((sum, v) => sum + v, 0),
  }
  return { plan, display }
}

// Freeze the tentative continuation once, using the official decision's
// ending charge. Never let later weather influence the official target.
export function continuation(start: number, first: Projection, preview?: Preview) {
  const later: Projection[] = []
  if (!preview?.later || preview.asOf > first.asOf || first.asOf - preview.asOf > 4 * hour)
    return later

  let soc = first.curve.at(-1)!
  for (const [i, inputs] of preview.later.entries()) {
    const next = preview.plans[i + 1]
    if (!next) break
    start = clock(start).end
    try {
      const { display } = projectNight(start, soc, inputs, next.status, next.asOf)
      later.push(display)
      soc = display.curve.at(-1)!
    } catch {
      // A broken tentative day must never prevent the official forecast.
      break
    }
  }
  return later
}

async function preview(
  model: Model,
  site: Site,
  history: Training[],
  start: number,
  asOf: number,
  soc: number,
): Promise<Preview> {
  const prior = evening(addDays(localDay(start), -1))
  const from = Math.max(prior, Math.floor(asOf / hour) * hour)
  const plans: Preview['plans'] = []
  const missing = { model, asOf, plans, run: null }
  if (history.length < 7) return { ...missing, failures: ['insufficient history'] }

  const { packet, lead, later, failures } = await latest(site, model, start, { from })
  if (!packet || !lead) return { ...missing, failures }
  const remaining = profile(prior, site, history, model, lead, from)
  const skip = Math.round((asOf - from) / (5 * minute))
  let initial = toEvening(
    prior,
    from + skip * 5 * minute,
    remaining.solar.slice(skip),
    remaining.home.slice(skip),
    soc,
  )
  const inputs: Energy[] = []
  for (const weather of [packet.weather, ...later]) {
    await yieldLoop()
    const { solar, home, reasons } = profile(start, site, history, model, weather)
    if (plans.length) inputs.push({ solar, home })
    const { display } = projectNight(
      start,
      initial,
      { solar, home },
      reasons.length ? 'warming' : 'preview',
      asOf,
    )
    plans.push(display)
    initial = display.curve.at(-1)!
    start = clock(start).end
  }

  const { run, fetched, published } = packet
  return { model, asOf, plans, later: inputs, run, fetched, published, failures }
}

export async function refreshPreviews(site: Site, start: number) {
  const at = Date.now()
  const cutoff = start - 5 * minute
  if (at >= cutoff) return
  const { day } = clock(start)
  const saved = await store.previews(day, cutoff)
  const due = models.filter(
    (model) =>
      !saved.some(
        (data) =>
          data.model === model && at - data.asOf < (data.plans[0] ? 3 * hour : 15 * minute),
      ),
  )
  if (!due.length) return

  const state = await snapshot(at)
  if (!state) throw new Error('Missing or stale SOC')
  const history = await store.training(await store.history(at))
  await Promise.all(
    due.map(async (model) => {
      const data = await preview(model, site, history, start, state.observedAt, state.soc)
      const source = model + '-' + Math.floor(at / (15 * minute))
      await store.append(day, [{ kind: 'preview', source, data }], cutoff)
    }),
  )
}
