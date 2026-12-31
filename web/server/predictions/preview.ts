import { setImmediate as yieldLoop } from 'node:timers/promises'

import type { Projection } from '../../app/predictions/types'

import { addDays, clock, evening, hour, localDay, minute } from './clock'
import { evaluate, toEvening, trajectory } from './dispatch'
import { profile, type Training } from './profiles'
import type { Site } from './solar'
import type { Store } from './store'
import { snapshot } from './telemetry'
import { providers, type Model, type Weather } from './types'
import { forecastUrl, parse, publication } from './weather'

export interface Preview {
  model: Model
  asOf: number
  plans: (Projection | null)[]
  later?: { solar: number[]; home: number[] }[]
  run: number | null
  fetched?: number
  published?: number | null
  failures: string[]
}

export function projection(
  start: number,
  solar: number[],
  home: number[],
  startSoc: number,
  target: number,
  asOf: number,
  status: Projection['status'],
): Projection {
  const { soc } = trajectory(start, solar, home, startSoc, target)
  return {
    asOf,
    status,
    target,
    curve: [startSoc, ...soc.filter((_, i) => i % 3 === 2)],
    minimum: Math.min(startSoc, ...soc),
    solar: solar.reduce((sum, v) => sum + v, 0),
    home: home.reduce((sum, v) => sum + v, 0),
  }
}

// Each night is optimized independently, starting at the preceding plan's end.
export function projectNight(
  start: number,
  initial: number,
  { solar, home }: { solar: number[]; home: number[] },
  asOf: number,
  status: Projection['status'],
) {
  const { low } = evaluate(start, solar, home, initial)
  return projection(start, solar, home, initial, low, asOf, status)
}

const coverage = {
  IFS: { hours: 119, days: 5 },
  RRFS: { hours: 84, days: 4 },
  HRRR: { hours: 48, days: 3 },
}

// Take a contiguous prefix of full delivery days from a single cycle. Some
// providers pad the remainder of the requested clock with nulls.
export function windows(
  body: Parameters<typeof parse>[0],
  model: Model,
  run: number,
  from: number,
  start: number,
) {
  const lead = parse(body, run, from, start)
  const days: Weather[] = []
  let next = start
  while (days.length < 3 && clock(next).end - run <= coverage[model].hours * hour) {
    try {
      days.push(parse(body, run, next))
    } catch {
      break
    }
    next = clock(next).end
  }
  if (!days.length) throw new Error('No full day')
  return { lead, days }
}

export async function plan(
  model: Model,
  site: Site,
  history: Training[],
  start: number,
  asOf: number,
  soc: number,
  { lead, days }: ReturnType<typeof windows>,
  later: NonNullable<Preview['later']> = [],
) {
  const prior = evening(addDays(localDay(start), -1))
  const from = Math.max(prior, Math.floor(asOf / hour) * hour)
  const remaining = profile(prior, site, history, model, lead, from)
  const skip = Math.round((asOf - from) / (5 * minute))
  let initial = toEvening(
    prior,
    from + skip * 5 * minute,
    remaining.solar.slice(skip),
    remaining.home.slice(skip),
    soc,
  )
  const plans: Preview['plans'] = [null, null, null]
  for (const [i, weather] of days.entries()) {
    await yieldLoop()
    const { solar, home, reasons } = profile(start, site, history, model, weather)
    if (i > 0) later.push({ solar, home })
    const p = projectNight(
      start,
      initial,
      { solar, home },
      asOf,
      reasons.length ? 'warming' : 'preview',
    )
    plans[i] = p
    // Commit the current one-day choice before considering any later day.
    initial = p.curve.at(-1)!
    start = clock(start).end
  }
  return plans
}

async function build(
  model: Model,
  site: Site,
  history: Training[],
  start: number,
  asOf: number,
  soc: number,
  now: () => number,
): Promise<Preview> {
  const failures: string[] = []
  const unavailable: Preview = { model, asOf, plans: [null, null, null], run: null, failures }
  if (history.length < 7) return { ...unavailable, failures: ['insufficient history'] }
  const from = Math.max(evening(addDays(localDay(start), -1)), Math.floor(asOf / hour) * hour)
  const product = coverage[model]
  const newest = Math.floor(asOf / (6 * hour)) * 6 * hour
  for (let run = newest; run >= newest - 12 * hour; run -= 6 * hour) {
    if (clock(start).end - run > product.hours * hour) break
    const budget = Math.min(15000, start - 5 * minute - now())
    if (budget < 1000) break
    try {
      const response = await fetch(forecastUrl(site, model, run, product.days), {
        signal: AbortSignal.timeout(budget),
        redirect: 'error',
      })
      if (!response.ok) {
        failures.push(`${run} HTTP ${response.status}`)
        await response.body?.cancel()
        if (response.status === 429) break
        continue
      }
      const input = windows(await response.json(), model, run, from, start)
      const fetched = now()
      const published = await publication(model, run)
      if (published !== null && !(run <= published && published <= fetched)) {
        failures.push(`${run} publication time`)
        continue
      }
      const later: NonNullable<Preview['later']> = []
      const plans = await plan(model, site, history, start, asOf, soc, input, later)
      return { model, asOf, plans, later, run, fetched, published, failures }
    } catch {
      // Never journal a request URL or private installation coordinates.
      failures.push(`${run} unavailable`)
    }
  }
  return unavailable
}

export async function refreshPreviews(db: Store, site: Site, now: () => number) {
  const at = now()
  const tonight = evening(localDay(at))
  const start = at < tonight ? tonight : clock(tonight).end
  const cutoff = start - 5 * minute
  if (at >= cutoff) return
  const { day } = clock(start)
  const saved = await db.records<Preview>(day, 'preview')
  const due = providers.filter(
    (model) =>
      !saved.some(
        ({ data }) =>
          data.model === model && at - data.asOf < (data.plans[0] ? 3 * hour : 15 * minute),
      ),
  )
  if (!due.length) return
  const state = await snapshot(at)
  const history = await db.training(await db.history(at))
  await Promise.all(
    due.map(async (model) => {
      const packet = await build(model, site, history, start, state.observedAt, state.soc, now)
      const source = model + '-' + Math.floor(at / (15 * minute))
      if (now() < cutoff)
        await db.append(day, [{ kind: 'preview', source, data: packet }], cutoff)
    }),
  )
}
