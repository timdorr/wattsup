import { expect, test } from 'vitest'

import { archiveEligible, archiveWindow, type ArchivedRun, rrfsPhase } from './archive'
import { clock, evening, hour, minute } from './clock'

test('archived availability follows Eastern cutoff including repeated hours', () => {
  const fall = evening('2026-10-31')
  const winter = evening('2026-11-01')
  expect(archiveWindow(fall, 'HRRR')[0].run).toBe(Date.parse('2026-10-31T18:00Z'))
  expect(archiveWindow(winter, 'HRRR')[0].run).toBe(Date.parse('2026-11-02T00:00Z'))
  for (const { run, available } of archiveWindow(fall, 'IFS')) {
    expect(available).toBeLessThan(fall - 5 * minute)
    expect(clock(fall).end - run).toBeLessThanOrEqual(47 * hour)
  }
})

test('allow a later archive download but reject an unavailable run or mismatched product', () => {
  const start = evening('2026-11-15')
  const series = Array(25).fill(14)
  const packet: ArchivedRun = {
    ...archiveWindow(start, 'RRFS')[0],
    source: 'RRFS',
    selector: 'ncep_rrfs_conus',
    provenance: 'noaa',
    historical: true,
    phase: 'operational',
    provider: 'NOAA',
    version: null,
    fetched: start + 72 * hour,
    published: start - 4 * hour,
    failures: [],
    weather: {
      ghi: series,
      dni: series,
      dhi: series,
      temp: series,
      cloud: series,
      humidity: series,
    },
  }
  expect(archiveEligible(start, 'RRFS', packet)).toBe(true)
  expect(archiveEligible(start, 'HRRR', packet)).toBe(false)
  for (const change of [
    { available: start - 5 * minute },
    { available: packet.run },
    { published: start },
    { published: null },
    { selector: 'ncep_hrrr_conus' },
    { phase: 'parallel' as const },
    { weather: { ...packet.weather, ghi: [0] } },
  ]) {
    expect(archiveEligible(start, 'RRFS', { ...packet, ...change })).toBe(false)
  }
})

test('exclude prototypes while retaining issued parallel deterministic RRFS runs', () => {
  expect(rrfsPhase(Date.parse('2026-08-10T18:00Z'))).toBeNull()
  expect(rrfsPhase(Date.parse('2026-08-13T18:00Z'))).toBe('parallel')
  expect(rrfsPhase(Date.parse('2026-11-03T18:00Z'))).toBe('operational')
  expect(archiveWindow(evening('2026-06-05'), 'RRFS')).toEqual([])
})
