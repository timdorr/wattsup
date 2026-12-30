import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { addDays, clock, evening, localDay, minute } from './clock.ts'
import { siteId } from './config.ts'
import { training } from './profiles.ts'
import type { Site } from './solar'
import type { Store } from './store'
import { type Actual, type Model, type Weather, models, providers } from './types.ts'
import { candidates, validate } from './weather.ts'

interface Pair {
  meta: { source: Model; selector: string; run: string; available: string; historical: boolean }
  values: number[][]
}

export interface Seed {
  actual: Actual
  weather: Partial<Record<Model, Pair>>
}

// The private study stores six columns in this order, including both endpoints.
// Historical run dates are for calibration only and never enter live captures.
export function decode(day: string, row: Seed) {
  const start = evening(addDays(day, -1))
  const { slots, end } = clock(start)
  const cutoff = start - 5 * minute
  const actual = row.actual
  if (
    end >= Date.now() ||
    ![
      actual.solar,
      actual.home,
      actual.soc,
      actual.peak_export,
      actual.peak_pv,
      actual.coverage,
    ].every((v) => v.length === slots.length && v.every((n) => Number.isFinite(n) && n >= 0)) ||
    actual.coverage.some((s) => s < 240 || s > 300.001)
  )
    throw new Error('Invalid training observations')
  const runs: Partial<Record<Model, Weather>> = {}
  for (const source of providers) {
    const packet = row.weather[source]
    if (!packet) continue
    const { meta, values } = packet
    const run = Date.parse(meta.run),
      available = Date.parse(meta.available)
    if (
      meta.source !== source ||
      meta.selector !== models[source] ||
      !meta.historical ||
      !candidates(start, cutoff).includes(run) ||
      !(run <= available && available < cutoff) ||
      values.some((v) => v.length !== 6)
    )
      throw new Error('Invalid training forecast')
    const column = (i: number) => values.map((v) => v[i])
    runs[source] = validate(
      {
        ghi: column(0),
        dni: column(1),
        dhi: column(2),
        temp: column(3),
        cloud: column(4),
        humidity: column(5),
      },
      start,
    )
  }
  return { start, actual, runs }
}

export async function seed(db: Store, site: Site, dir: string) {
  await db.checkSite(siteId(site), true)
  const existing = await db.site()
  if (existing && siteId(existing) !== siteId(site))
    throw new Error('Different site already seeded')
  const days = (await readdir(dir))
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort()
  if (!days.length) throw new Error('Missing seed history')
  let inserted = 0
  for (const name of days) {
    const day = name.slice(0, 10)
    const row: Seed = JSON.parse(await readFile(join(dir, name), 'utf8'))
    const { start, actual, runs } = decode(day, row)
    const input = await training(start, site, actual, runs)
    inserted += await db.append(day, [
      { kind: 'history', data: { input, site: siteId(site), archive: row } },
    ])
  }
  // Publish the singleton only after the private training import completed.
  if (!existing) await db.append(localDay(Date.now()), [{ kind: 'site', data: site }])
  return inserted
}
