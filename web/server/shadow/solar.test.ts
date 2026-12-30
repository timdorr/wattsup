import { expect, test } from 'vitest'

import { basis, distribute, predict, train } from './solar'
import type { Actual, Weather } from './types.ts'

// Fabricated daylight profiles for an ocean point, with an arbitrary
// monthly turbidity ramp. Numerical references match the reference simulator.
const site = {
  latitude: 30,
  longitude: -75,
  altitude: 100,
  turbidity: Array.from({ length: 12 }, (_, m) => m + 2),
  dc_kw: 10,
  azimuth: 185,
  tilt: 25,
}

function profile(start: number, bins: number): Weather {
  const sun = Array.from({ length: bins / 12 + 1 }, (_, i) => {
    const hour = new Date(start + i * 3_600_000).getUTCHours()
    return Math.max(0, 1 - Math.abs(hour - 17) / 6)
  })
  return {
    ghi: sun.map((v) => 700 * v),
    dni: sun.map((v) => 600 * v),
    dhi: sun.map((v) => 100 * v),
    temp: sun.map((v) => 10 + 20 * v),
    cloud: sun.map((v) => 80 - 60 * v),
    humidity: sun.map(() => 50),
  }
}

function observed(physical: number[]): Actual {
  return {
    solar: physical.map((kw) => (0.65 * kw) / 12),
    home: physical.map(() => 1),
    peak_export: physical.map(() => 0),
    peak_pv: physical,
    soc: physical.map(() => 65),
    coverage: physical.map(() => 300),
  }
}

test.each([
  ['2026-03-08T04:00Z', 276, 156, 830.8623923797351, 5.03024984836952, 134, 20.02570030558276],
  ['2026-11-01T03:00Z', 300, 168, 455.2105352717634, 4.98957583576716, 113, 19.61914995648139],
  ['2028-02-29T04:00Z', 288, 156, 808.452603367948, 4.98560917175138, 131, 19.76195036260713],
  ['2026-12-31T04:00Z', 288, 156, 455.365344502288, 4.64976725836337, 109, 18.21590597776707],
] as const)(
  'clear sky and site calibration on %s',
  (time, bins, pos, clear, kw, count, total) => {
    const start = Date.parse(time)
    const s = basis(start, site, profile(start, bins))
    expect(s.clear[pos]).toBeCloseTo(clear, 8)
    expect(s.physical[pos]).toBeCloseTo(kw, 10)
    const day = train(s, observed(s.physical))
    const result = predict(s, Array(7).fill(day), [])
    expect(result.daylightBins).toBe(count * 7)
    expect(result.solar).toHaveLength(bins)
    expect(result.solar.reduce((a, b) => a + b, 0)).toBeCloseTo(total, 9)
  },
)

test('sunrise split preserves the hour mean and dark hours have uniform weights', () => {
  const weights = [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3]
  const values = distribute(50, weights)
  expect(values).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 100, 200, 300])
  expect(distribute(5, [0, 0, 0])).toEqual([5, 5, 5])
})

test('missing beam uses Erbs and warm-up conservatively caps the raw daily total', () => {
  const start = Date.parse('2026-03-08T04:00Z')
  const weather = profile(start, 276)
  weather.dni.fill(null)
  const s = basis(start, site, weather)
  expect(s.erbs).toBe(true)
  expect(s.physical[156]).toBeCloseTo(3.080313487697909, 10)
  const actual = observed(s.physical)
  const day = train(s, actual)
  const result = predict(s, Array(6).fill(day), actual.solar)
  expect(result.coefficients).toBeNull()
  expect(result.solar[156]).toBeCloseTo(actual.solar[156], 10)
  expect(result.solar[0]).toBe(0)
})

test('suspect near-full exports cannot influence fitted generation', () => {
  const start = Date.parse('2026-12-31T04:00Z')
  const s = basis(start, site, profile(start, 288))
  const actual = observed(s.physical)
  actual.soc[156] = 99
  actual.peak_export[156] = 22
  const prior = train(s, actual)
  actual.solar[156] = 0
  expect(train(s, actual)).toEqual(prior)
})
