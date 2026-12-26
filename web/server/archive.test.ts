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
    expect(buckets[0].battery.coveredMs).toBe(7000)
    expect(buckets[0].battery.wattHours).toBeCloseTo((-65.125 * 7) / 3600, 10)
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
