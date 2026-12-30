import { expect, test, vi, afterEach } from 'vitest'

import { clock, evening, hour, minute } from './clock'
import { candidates, eligible, latest, parse } from './weather'
import { models } from './types'

const site = {
  latitude: 0,
  longitude: 0,
  dc_kw: 10,
  tilt: 10,
  altitude: 0,
  azimuth: 180,
  turbidity: [],
}
function fixture(run: number) {
  const time = Array.from({ length: 48 }, (_, i) =>
    new Date(run + i * hour).toISOString().slice(0, 16),
  )
  return {
    utc_offset_seconds: 0,
    hourly: {
      time,
      temperature_2m: time.map(() => 22),
      cloud_cover: time.map(() => 40),
      shortwave_radiation: time.map((_, i) => i * 10),
    },
    hourly_units: { temperature_2m: '°C', shortwave_radiation: 'W/m²', cloud_cover: '%' },
  }
}

afterEach(() => vi.unstubAllGlobals())
test.each([
  ['2026-03-07', 23],
  ['2026-10-31', 25],
  ['2026-12-29', 24],
] as const)('hour-ending radiation through %s', (date, n) => {
  const start = evening(date)
  const cutoff = start - 5 * minute
  expect(clock(start).slots).toHaveLength(n * 12)
  for (const run of candidates(start, cutoff)) {
    const data = fixture(run)
    const w = parse(data, run, start)
    expect(w.ghi).toHaveLength(n + 1)
    expect(w.ghi[1]).toBe(((start - run) / hour + 1) * 10)
    expect(w.ghi.at(-1)).toBe(((start - run) / hour + n) * 10)
    expect(w.dni[1]).toBeNull()
    data.hourly_units.shortwave_radiation = 'kWh'
    expect(() => parse(data, run, start)).toThrow()
    expect(() => parse(fixture(run + 6 * hour), run, start)).toThrow()
    const gap = fixture(run)
    gap.hourly.temperature_2m[(start - run) / hour + 3] = NaN
    expect(() => parse(gap, run, start)).toThrow()
  }
})

test('a missing cycle falls back to the same product, never a late one', async () => {
  const start = evening('2026-12-29')
  const cutoff = start - 5 * minute
  let now = cutoff - minute
  const [first, second] = candidates(start, now)
  const seen: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL | string) => {
      if (typeof url === 'string') return Response.json({})
      seen.push(url.searchParams.get('models')!)
      if (seen.length === 1) return new Response(null, { status: 400 })
      return Response.json(fixture(second))
    }),
  )
  const { packet } = await latest(site, 'RRFS', start, () => now)
  expect(seen).toEqual([models.RRFS, models.RRFS])
  expect(packet?.run).toBe(second)
  expect(eligible(start, 'IFS', packet!)).toBe(false)
  expect(eligible(start, 'RRFS', { ...packet!, published: cutoff })).toBe(false)
  expect(eligible(start, 'RRFS', { ...packet!, fetched: cutoff })).toBe(false)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      now = cutoff
      return Response.json(fixture(first))
    }),
  )
  expect((await latest(site, 'RRFS', start, () => now)).packet).toBeUndefined()
})

test('rate limit stops one product without a retry storm', async () => {
  const start = evening('2026-10-31')
  const request = vi.fn(async () => new Response(null, { status: 429 }))
  vi.stubGlobal('fetch', request)
  expect((await latest(site, 'HRRR', start, () => start - 10 * minute)).packet).toBeUndefined()
  expect(request).toHaveBeenCalledTimes(1)
})
