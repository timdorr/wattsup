import { afterEach, expect, test, vi } from 'vitest'

import { clock, evening, hour, minute } from './clock'
import { evaluate, toEvening, trajectory } from './dispatch'
import { plan, projection, refreshPreviews, windows, type Preview } from './preview'
import type { Store } from './store'
import { models } from './types'

const read = vi.hoisted(() => vi.fn(async (at: number) => ({ soc: 60, observedAt: at - 2000 })))
vi.mock('./telemetry', () => ({ snapshot: read }))

const site = {
  latitude: 30,
  longitude: -75,
  dc_kw: 10,
  azimuth: 180,
  tilt: 20,
  altitude: 50,
  turbidity: Array(12).fill(3),
}
const start = evening('2026-12-30')
const at = start - 7 * hour
const run = Date.parse('2026-12-30T12:00Z')

function fixture(init: number, count = 120) {
  const time = Array.from({ length: count }, (_, h) =>
    new Date(init + h * hour).toISOString().slice(0, 16),
  )
  return {
    utc_offset_seconds: 0,
    hourly: {
      time,
      shortwave_radiation: time.map((t) =>
        Math.max(0, 700 - Math.abs(Number(t.slice(11, 13)) - 17) * 120),
      ),
      temperature_2m: time.map(() => 20),
      cloud_cover: time.map(() => 50),
    },
    hourly_units: { shortwave_radiation: 'W/m²', temperature_2m: '°C', cloud_cover: '%' },
  }
}

function history(first: number) {
  return Array.from({ length: 7 }, (_, i) => {
    const past = first - (8 - i) * 24 * hour
    return { start: past, home: Array(288).fill(0.5), solar: Array(288).fill(0.15), pairs: {} }
  })
}

afterEach(() => vi.unstubAllGlobals())
test('provider limits and missing endpoints stop the entire remaining chain', () => {
  const data = fixture(run)
  expect(windows(data, 'IFS', run, at, start).days).toHaveLength(3)
  expect(windows(data, 'RRFS', run, at, start).days).toHaveLength(2)
  expect(windows(data, 'HRRR', run, at, start).days).toHaveLength(1)
  data.hourly.temperature_2m[50] = NaN
  expect(windows(data, 'IFS', run, at, start).days).toHaveLength(1)
  data.hourly.shortwave_radiation[35] = NaN
  expect(() => windows(data, 'IFS', run, at, start)).toThrow()
})

test('carry exact ending SOC and keep earlier decisions independent of later weather', async () => {
  const input = windows(fixture(run), 'IFS', run, at, start)
  const days = await plan('IFS', site, history(start), start, at, 77, input)
  expect(days[0]?.status).toBe('warming')
  expect(days[0]!.curve[0]).toBeLessThan(77)
  for (const i of [1, 2]) expect(days[i]!.curve[0]).toBe(days[i - 1]!.curve.at(-1))
  input.days[1].ghi.fill(0)
  const changed = await plan('IFS', site, history(start), start, at, 77, input)
  expect(changed[0]).toEqual(days[0])
  expect(changed[1]?.solar).toBe(0)
})

test.each([
  ['2026-03-07', 23],
  ['2026-10-31', 25],
] as const)('partial-day bridge and chart use elapsed intervals on %s', (day, hours) => {
  const first = evening(day)
  const { slots, end } = clock(first)
  const sun = slots.map(() => 0),
    load = slots.map(() => 0.2)
  const target = evaluate(first, sun, load, 80).low
  const forecast = projection(first, sun, load, 80, target, first - 5 * minute, 'official')
  expect(forecast.curve.length).toBe(hours * 4 + 1)
  const actual = trajectory(first, sun, load, 80, target).soc
  expect(forecast.curve[slots.indexOf(7 * 12) / 3]).toBe(actual[slots.indexOf(7 * 12) - 1])
  expect(forecast.curve.at(-1)).toBe(actual.at(-1))
  const hold = trajectory(first, sun, load, 80, 80).soc
  const skip = slots.indexOf(7 * 12)
  expect(hold[skip - 1]).toBe(80)
  expect(
    toEvening(first, first + skip * 5 * minute, sun.slice(skip), load.slice(skip), 80),
  ).toBe(hold.at(-1))
  expect(toEvening(first, end, [], [], 62)).toBe(62)
})

test('preview cache survives restarts, retries only unavailable models and respects cutoff', async () => {
  const saved: { day: string; kind: string; data: Preview }[] = []
  const db = {
    records: async (day: string, kind: string) =>
      saved.filter((row) => row.day === day && row.kind === kind),
    append: async (day: string, entries: typeof saved) =>
      saved.push(...entries.map((r) => ({ ...r, day }))),
    history: async () => [],
    training: async () => history(start),
  } as unknown as Store
  const requests = vi.fn(async (url: URL | string) => {
    if (typeof url === 'string') return Response.json({})
    if (url.searchParams.get('models') === models.HRRR)
      return new Response(null, { status: 429 })
    return Response.json(fixture(Date.parse(url.searchParams.get('run') + 'Z')))
  })
  vi.stubGlobal('fetch', requests)
  await refreshPreviews(db, site, () => at)
  expect(saved.map((r) => r.kind)).toEqual(['preview', 'preview', 'preview'])
  expect(saved.filter((r) => r.data.plans[0])).toHaveLength(2)
  const count = requests.mock.calls.length
  await refreshPreviews(db, site, () => at + 5 * minute)
  expect(requests.mock.calls).toHaveLength(count)
  await refreshPreviews(db, site, () => at + 16 * minute)
  expect(saved.slice(-1)[0].data.model).toBe('HRRR')
  expect(requests.mock.calls).toHaveLength(count + 1)
  await refreshPreviews(db, site, () => at + 3 * hour)
  expect(saved).toHaveLength(7)
  await refreshPreviews(db, site, () => start - 5 * minute)
  expect(saved).toHaveLength(7)

  // At 23:00 the new evening's first delivery date remains stable through midnight.
  await refreshPreviews(db, site, () => start + minute)
  expect(saved.slice(-1)[0].day).toBe('2027-01-01')
  await refreshPreviews(db, site, () => start + hour + minute)
  expect(saved).toHaveLength(11)
  expect(saved.at(-1)?.data.model).toBe('HRRR')
})
