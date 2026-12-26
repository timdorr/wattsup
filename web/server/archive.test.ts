import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'vitest'

import { openArchive } from './archive.ts'
import { compactHour } from './history.ts'
import { readSite } from './site.ts'

test('a rolling archive is private to the database and calibrated meter profile', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'history-'))
  const at = Date.parse('2026-01-01T00:00:00Z')
  const site = readSite('site.example.json')
  const cache = openArchive(directory, site, 'local')

  try {
    await cache.trim(at)
    const row = {
      at,
      home: null,
      solar: null,
      soc: null,
      grid: null,
      battery: -330.25,
      utility: null,
      backup: false,
    }
    const buckets = compactHour([row, { ...row, at: at + 7000, battery: 200 }], at)
    expect(buckets[0].battery).toBe(200)
    expect(buckets[0].min.battery).toBe(-330.25)
    await cache.save(at, buckets)

    expect(await openArchive(directory, site, 'local').read(at)).toEqual(buckets)
    expect(await openArchive(directory, site, 'other').read(at)).toBeUndefined()

    const otherColors = { ...site, thresholds: undefined }
    expect(await openArchive(directory, otherColors, 'local').read(at)).toEqual(buckets)

    const newReserve = structuredClone(site)
    newReserve.battery.minimumSoc = 30
    newReserve.battery.capacityKwh = 100
    expect(await openArchive(directory, newReserve, 'local').read(at)).toEqual(buckets)

    const recalibrated = structuredClone(site)
    recalibrated.grid.wattsPerUnit = -10
    expect(await openArchive(directory, recalibrated, 'local').read(at)).toBeUndefined()

    await writeFile(
      join(directory, 'history', at + '.json'),
      JSON.stringify({ profile: 'old', buckets }),
    )
    expect(await cache.read(at)).toBeUndefined()

    await cache.trim(at + 31 * 86_400_000)
    expect(await cache.read(at)).toBeUndefined()
  } finally {
    await rm(directory, { recursive: true })
  }
})

test('a version 3 cache still restores the chart without its old integral', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'history-'))
  const site = readSite('site.example.json')
  const cache = openArchive(directory, site, 'local')
  const at = Date.parse('2026-01-01T00:00:00Z')

  try {
    await cache.trim(at)
    const profile = createHash('sha256')
      .update(
        JSON.stringify([
          3,
          'local',
          site.solar,
          site.home,
          site.battery.register,
          site.battery.wattsPerUnit,
          site.battery.meters,
          site.grid,
          site.soc,
        ]),
      )
      .digest('hex')
    const charts = compactHour([], at)
    const buckets = charts.map((chart) => ({
      chart,
      battery: { wattHours: 4500, coveredMs: 300_000 },
    }))

    await writeFile(
      join(directory, 'history', at + '.json'),
      JSON.stringify({ profile, buckets }),
    )
    expect(await cache.read(at)).toEqual(charts)
  } finally {
    await rm(directory, { recursive: true })
  }
})
