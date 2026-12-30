import { expect, test } from 'vitest'

import { addDays, clock, evening } from './clock'
import { evaluate } from './dispatch'
import { profile, training, type Training } from './profiles'
import { variability } from './evaluation'

const site = {
  latitude: 0,
  longitude: -75,
  dc_kw: 10,
  azimuth: 180,
  tilt: 10,
  altitude: 194,
  turbidity: [4.25, 4.65, 5.1, 4.6, 4.6, 4.75, 4.5, 4.35, 4.95, 5.1, 4.7, 4.45],
}
const light = (hour: number) => Math.max(0, Math.cos(((hour - 13) * Math.PI) / 12))

function weather(temp: number) {
  const sun = Array.from({ length: 25 }, (_, i) => light((i + 23) % 24))
  return {
    ghi: sun.map((v) => 700 * v),
    dni: sun.map((v) => 610 * v),
    dhi: sun.map((v) => 100 * v),
    temp: sun.map(() => temp),
    cloud: sun.map(() => 40),
    humidity: sun.map(() => 60),
  }
}

// Replicate the temperature-adjusted forecast example with no site observations.
test('prior-only calibration, separate source warm-up and seven-day baseline', async () => {
  const days: Training[] = []
  for (let i = 0; i < 7; i++) {
    const start = evening(addDays('2025-12-31', i))
    const temp = 5 + i * 5
    const { slots } = clock(start)
    days.push(
      await training(
        start,
        site,
        {
          solar: slots.map((s) => light(Math.floor(s / 12)) / 12),
          home: slots.map(
            (s) =>
              (4 +
                (s < 84 || s >= 276 ? Math.max(18 - temp, 0) : 0.5 * Math.max(temp - 22, 0))) /
              12,
          ),
          soc: slots.map(() => 55),
          peak_export: slots.map(() => 0),
          peak_pv: slots.map(() => 5),
          coverage: slots.map(() => 300),
        },
        { IFS: weather(temp) },
      ),
    )
  }
  const start = evening('2026-01-09')
  const base = profile(start, site, days, 'A')
  const g = profile(start, site, days, 'IFS', weather(7))
  expect(g.reasons).toEqual([])
  expect(base.home[0]).toBeCloseTo(0.6190476190476192, 12)
  expect(g.home[0]).toBeCloseTo(1.2235075692659212, 12)
  expect(g.home[112]).toBeCloseTo(0.3393316195372752, 12)
  expect(g.solar[151]).toBeCloseTo(0.08403866051934321, 11)
  const plan = evaluate(start, g.solar, g.home, 63)
  expect(plan).toMatchObject({ low: 98, high: 98 })
  expect(plan.options[78].cost).toBeCloseTo(14.451029330536837, 10)
  const provisional = profile(start, site, days, 'RRFS', weather(7))
  expect(provisional.reasons).toHaveLength(2)
  expect(provisional.home).toEqual(base.home)
  expect(provisional).toMatchObject({ pairs: 0, coefficients: null })
  expect(() => profile(start, site, days, 'HRRR')).toThrow()
  expect(() => profile(start, site, days.slice(1), 'A')).toThrow()
})

test('partly cloudy subset is determined by measured PV only', () => {
  expect(variability([0, 1, 0, 1, 0, 1, 0])).toEqual({
    rises: 3,
    falls: 3,
    partly_cloudy: true,
  })
  expect(variability([0, 1, 0, 1, 0, 1]).partly_cloudy).toBe(false)
  expect(variability([0, 0.35, 0, 0.35, 0, 0.35, 0]).partly_cloudy).toBe(false)
})
