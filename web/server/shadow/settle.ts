import { addDays, clock, evening, hour, minute } from './clock'
import { siteId } from './config'
import { comparison } from './evaluation'
import type { Prediction } from './decision'
import { inWindow, type Frozen } from './issue'
import { training } from './profiles'
import type { Site } from './solar'
import type { Store } from './store'
import * as telemetry from './telemetry'
import { providers, sources, type Source, type Model, type Weather } from './types'

// Settlement is the only phase allowed to read manual settings or realized
// flows. Persist observations and the new training features atomically.
export async function settle(db: Store, site: Site, day: string, at: number) {
  const start = evening(addDays(day, -1))
  const { end } = clock(start)
  if (at < end + 10 * minute || (await db.records(day, 'evaluation')).length) return
  const actual = await telemetry.day(start)
  const state = await telemetry.snapshot(start).catch((error) => {
    if (error instanceof telemetry.MissingSoc) return null
    throw error
  })
  if (!state || !telemetry.valid(actual)) {
    if (at < end + 48 * hour) return
    await db.append(day, [
      {
        kind: 'evaluation',
        data: {
          score: { day, status: 'invalid' },
          reason: !state ? 'boundary SOC' : 'coverage or continuity',
          coverage: actual.coverage,
          manual: await telemetry.manual(start),
        },
      },
    ])
    return
  }

  const [snapshot] = await db.records<Frozen>(day, 'snapshot')
  const forecasts: Partial<Record<Source, Prediction>> = {}
  const runs: Partial<Record<Model, Weather>> = {}
  if (snapshot) {
    if (!inWindow(snapshot.data, snapshot.at, start) || snapshot.data.site !== siteId(site))
      throw new Error('Invalid prediction snapshot')
    for (const { source, at: recorded, data } of await db.records<
      Prediction & { issued: number; version: string }
    >(day, 'forecast')) {
      if (
        sources.includes(source as Source) &&
        data.version === snapshot.data.version &&
        recorded < start &&
        data.issued >= snapshot.data.captured &&
        data.issued < start
      )
        forecasts[source as Source] = data
    }
    for (const source of providers) runs[source] = snapshot.data.runs[source]?.weather
  }
  const manual = await telemetry.manual(start)
  const evaluation = comparison(actual, state.soc, manual.target, forecasts)
  const input = await training(start, site, actual, runs)
  await db.append(day, [
    { kind: 'evaluation', data: { ...evaluation, actual, state, manual } },
    { kind: 'history', data: { input, site: siteId(site) } },
  ])
}
