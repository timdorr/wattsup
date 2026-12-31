import { setImmediate as yieldLoop } from 'node:timers/promises'

import { models, type Model } from '../../app/predictions/types'

import { clock, minute } from './clock'
import { continuation, projectNight } from './preview'
import { profile, type Training } from './profiles'
import type { Site } from './solar'
import * as store from './store'
import { snapshot } from './telemetry'
import { sources, type Source } from './types'
import { eligible, latest, type Run } from './weather'

const version = 'scenario-g-v1'

interface Frozen {
  site: string
  version: string
  start: number
  cutoff: number
  captured: number
  state: NonNullable<Awaited<ReturnType<typeof snapshot>>>
  days: string[]
  runs: Partial<Record<Model, Run>>
}

export type Prediction = ReturnType<typeof predict>

async function available(start: number) {
  const runs: Frozen['runs'] = {}
  const cutoff = start - 5 * minute
  for (const { at, data } of await store.records<Run>(clock(start).day, 'run')) {
    if (at >= cutoff || !eligible(start, data)) continue
    if ((runs[data.source]?.run ?? 0) < data.run) runs[data.source] = data
  }
  return runs
}

export async function prepare(site: Site, start: number) {
  const cached = await available(start)
  const { day } = clock(start)
  await Promise.all(
    models.map(async (source) => {
      const { packet, failures } = await latest(site, source, start, { cached: cached[source] })
      if (packet) {
        await store.append(
          day,
          [{ kind: 'run', source: source + '-' + packet.run, data: packet }],
          start - 5 * minute,
        )
      } else if (failures.length) {
        await store.append(day, [
          { kind: 'failure', source: source + '-' + Date.now(), data: { failures } },
        ])
      }
    }),
  )
}

// The 60-second grace period applies only to capture. All inputs stop at 22:55.
export async function frozenDay(site: Site, start: number) {
  const { day } = clock(start)
  const cutoff = start - 5 * minute
  const deadline = cutoff + minute
  let [row] = await store.records<Frozen>(day, 'snapshot')
  if (!row && Date.now() >= cutoff && Date.now() < deadline) {
    const state = await snapshot(cutoff)
    const captured = Date.now()
    if (!state) throw new Error('Missing or stale SOC at cutoff')
    if (captured >= deadline) return
    const data: Frozen = {
      site: site.id,
      version,
      start,
      cutoff,
      captured,
      state,
      days: await store.history(cutoff),
      runs: await available(start),
    }
    await store.append(day, [{ kind: 'snapshot', data }], deadline)
    // Even concurrent starts must use the same committed snapshot.
    row = (await store.records<Frozen>(day, 'snapshot'))[0]
  }
  if (!row) return
  const f = row.data
  if (
    f.start !== start ||
    f.cutoff !== cutoff ||
    f.captured < cutoff ||
    f.captured >= deadline ||
    row.at >= deadline ||
    f.version !== version ||
    f.site !== site.id
  )
    throw new Error('Invalid prediction snapshot')
  return f
}

function predict(site: Site, frozen: Frozen, history: Training[], source: Source) {
  const { start, state, runs } = frozen
  const weather = source === 'A' ? undefined : runs[source]?.weather
  try {
    const input = profile(start, site, history, source, weather)
    const warming = input.reasons.length > 0
    const result = projectNight(start, state.soc, input, warming ? 'warming' : 'official')
    const status = warming ? 'provisional' : 'ready'
    return { version, issued: result.display.asOf, status, profile: input, ...result } as const
  } catch {
    const reason =
      history.length < 7
        ? 'insufficient history'
        : source !== 'A' && !weather
          ? 'no eligible run'
          : 'invalid model inputs'
    return { version, issued: Date.now(), status: 'unavailable' as const, reason }
  }
}

export async function issue(site: Site, start: number) {
  const frozen = await frozenDay(site, start)
  if (!frozen) return false
  const { day } = clock(start)
  const done = await store.records(day, 'forecast')
  if (done.length === sources.length) return true
  const history = await store.training(frozen.days)
  const previews = await store.previews(day, frozen.cutoff).catch(() => [])
  if (history.some((d) => clock(d.start).end >= frozen.cutoff))
    throw new Error('Unreleased observation')

  for (const source of sources) {
    if (done.some((row) => row.source === source)) continue
    await yieldLoop()
    if (Date.now() >= start) return false
    const result = predict(site, frozen, history, source)
    const preview = previews.find((p) => p.model === source)
    const later =
      result.status !== 'unavailable' ? continuation(start, result.display, preview) : []
    const data = { ...result, later }
    await store.append(day, [{ kind: 'forecast', source, data }], start)
  }
  return true
}
