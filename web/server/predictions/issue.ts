import { setImmediate as yieldLoop } from 'node:timers/promises'

import { staleMs } from '../../app/freshness'

import { clock, minute } from './clock'
import { siteId } from './config'
import { decide, type Prediction } from './decision'
import { projection } from './preview'
import type { Site } from './solar'
import type { Store } from './store'
import type { snapshot } from './telemetry'
import { providers, sources, type Model } from './types'
import { eligible, latest, type Run } from './weather'

const version = 'scenario-g-v1'

export interface Frozen {
  site: string
  version: string
  start: number
  cutoff: number
  captured: number
  state: Awaited<ReturnType<typeof snapshot>>
  days: string[]
  runs: Partial<Record<Model, Run>>
}

export function inWindow(frozen: Frozen, recorded: number, start: number) {
  const cutoff = start - 5 * minute
  return (
    frozen.start === start &&
    frozen.cutoff === cutoff &&
    frozen.captured >= cutoff &&
    frozen.captured < cutoff + minute &&
    recorded < cutoff + minute
  )
}

export function official(start: number, soc: number, issued: number, result: Prediction) {
  if (result.status === 'unavailable') return undefined
  const { solar, home } = result.profile
  return projection(
    start,
    solar,
    home,
    soc,
    result.plan.low,
    issued,
    result.status === 'ready' ? 'official' : 'warming',
  )
}

async function available(db: Store, start: number) {
  const runs: Frozen['runs'] = {}
  const rows = await db.records<Run>(clock(start).day, 'run')
  for (const { at, data } of rows) {
    const source = data.source
    if (
      !providers.includes(source) ||
      at >= start - 5 * minute ||
      !eligible(start, source, data)
    )
      continue
    if ((runs[source]?.run ?? 0) < data.run) runs[source] = data
  }
  return runs
}

export async function prepare(db: Store, site: Site, start: number, now: () => number) {
  const cutoff = start - 5 * minute
  if (now() < start - 45 * minute || now() >= cutoff) return
  const cached = await available(db, start)
  const { day } = clock(start)
  await Promise.all(
    providers.map(async (source) => {
      const { packet, failures } = await latest(site, source, start, now, cached[source])
      if (packet) {
        await db.append(
          day,
          [{ kind: 'run', source: source + '-' + packet.run, data: packet }],
          cutoff,
        )
      } else if (failures.length) {
        await db.append(day, [
          { kind: 'failure', source: source + '-' + now(), data: { failures } },
        ])
      }
    }),
  )
}

async function freeze(
  db: Store,
  site: Site,
  start: number,
  read: typeof snapshot,
  now: () => number,
) {
  const { day } = clock(start)
  const cutoff = start - 5 * minute
  const deadline = cutoff + minute
  const at = now()
  if (at < cutoff || at >= deadline) return
  const state = await read(cutoff)
  const captured = now()
  if (
    captured < cutoff ||
    captured >= deadline ||
    cutoff - state.observedAt >= staleMs ||
    state.observedAt > cutoff
  )
    return
  const frozen: Frozen = {
    site: siteId(site),
    version,
    start,
    cutoff,
    captured,
    state,
    days: await db.history(cutoff),
    runs: await available(db, start),
  }
  if (now() < deadline) await db.append(day, [{ kind: 'snapshot', data: frozen }], deadline)
}

export async function issue(
  db: Store,
  site: Site,
  start: number,
  read: typeof snapshot,
  now: () => number,
) {
  if (now() < start - 5 * minute || now() >= start) return
  const { day } = clock(start)
  let [row] = await db.records<Frozen>(day, 'snapshot')
  if (!row) {
    await freeze(db, site, start, read, now)
    // Concurrent starts must all use the one committed snapshot.
    row = (await db.records<Frozen>(day, 'snapshot'))[0]
  }
  if (!row) return false
  const frozen = row.data
  if (
    !inWindow(frozen, row.at, start) ||
    frozen.version !== version ||
    frozen.site !== siteId(site)
  ) {
    throw new Error('Invalid prediction snapshot')
  }
  const done = await db.records(day, 'forecast')
  if (done.length === sources.length) return true
  const history = await db.training(frozen.days)
  if (history.some((d) => clock(d.start).end >= frozen.cutoff))
    throw new Error('Unreleased observation')

  for (const source of sources) {
    if (done.some((d) => d.source === source)) continue
    await yieldLoop()
    if (now() >= start) return false
    const run = source === 'A' ? undefined : frozen.runs[source]
    const result = decide(start, site, history, frozen.state.soc, source, run?.weather)
    const issued = now()
    if (issued >= start) return false
    await db.append(
      day,
      [
        {
          kind: 'forecast',
          source,
          data: {
            ...result,
            issued,
            version,
            display: official(start, frozen.state.soc, issued, result),
          },
        },
      ],
      start,
    )
  }
  return true
}
