import { expect, test } from 'vitest'

import type { Reading } from '../model.ts'
import { midnight } from '../time.ts'

import { createHistory, integrate } from './history.ts'

function frame(at: number, grid = 1000): Reading {
  return {
    at,
    solar: 3600,
    home: 1800,
    battery: -2800,
    soc: 70,
    grid,
    utility: null,
    backup: false,
  }
}

test('retains spikes, zeroes and empty 20-second windows separately', () => {
  const rows = [frame(100, 0), frame(1500, 8000), frame(2400, 0), frame(45_000, -10)]
  const history = createHistory('UTC')
  history.record(rows)
  const chart = history.summary(45_000, '3h').history

  expect(chart).toHaveLength(540)
  expect(chart.at(-3)).toMatchObject({ at: 0, grid: 0, min: { grid: 0 }, max: { grid: 8000 } })
  expect(chart.at(-2)).toMatchObject({ at: 20_000, grid: null, solar: null })
  expect(chart.at(-1)).toMatchObject({ at: 40_000, grid: -10 })
})

test('integrates by elapsed time through a zero crossing and clips at midnight', () => {
  const rows = [frame(-2000, 7200), frame(6000, -7200), frame(9500, -7200)]
  const energy = integrate(rows, 0, 9500)

  expect(energy.solar).toBeCloseTo(0.0095, 6)
  expect(energy.home).toBeCloseTo(0.00475, 6)
  expect(energy.imported).toBeCloseTo(0.001, 6)
  expect(energy.exported).toBeCloseTo(0.011, 6)
  expect(energy.incomplete).toBe(false)
})

test('flags incomplete coverage and repairs old gaps without replacing newer samples', () => {
  const history = createHistory('UTC')
  const first = Array.from({ length: 31 }, (_, i) => frame(i * 10_000))
  history.record([...first.slice(0, 2), ...first.slice(3), frame(310_000, 0)])

  const partial = history.summary(310_000)
  expect(partial.today.incomplete).toBe(true)
  expect(partial.today.solar).toBeCloseTo(0.29, 6)

  history.record([frame(20_000), frame(20_000), frame(320_000, 0)])

  const repaired = history.summary(320_000)
  expect(repaired.today.solar).toBeCloseTo(0.32, 6)
  expect(repaired.today.incomplete).toBe(false)
  expect(repaired.history.at(-1)?.grid).toBe(0)
})

test.each([
  ['2026-03-08T23:59:59-04:00', '2026-03-08T05:00:00Z'],
  ['2026-11-01T23:59:59-05:00', '2026-11-01T04:00:00Z'],
])('uses the site offset at midnight on %s', (time, expected) => {
  expect(midnight(Date.parse(time), 'America/New_York')).toBe(Date.parse(expected))
})

test('resets energy at local midnight and retains the previous evening on the chart', () => {
  const history = createHistory('America/New_York')
  const start = Date.parse('2026-01-15T05:00:00Z')
  history.record([frame(start - 5000), frame(start - 2000)])

  expect(history.summary(start - 2000).today.solar).toBeCloseTo(0.003, 6)

  history.record([frame(start + 1000)])
  const next = history.summary(start + 1000)

  expect(next.today.solar).toBeCloseTo(0.001, 6)
  expect(next.history.at(-2)?.solar).toBe(3600)
})

test('freezes the chart window at the last real observation during a stall', () => {
  const history = createHistory('UTC')
  history.record([frame(50_000)])

  const stalled = history.summary(180_000, '3h')

  expect(stalled.today.incomplete).toBe(true)
  expect(stalled.history.at(-1)).toMatchObject({ at: 40_000, home: 1800 })
})

test.each([
  ['1h', 5, 720],
  ['3h', 20, 540],
  ['6h', 30, 720],
  ['12h', 60, 720],
  ['24h', 120, 720],
  ['2d', 300, 576],
  ['7d', 900, 672],
  ['14d', 1800, 672],
  ['30d', 3600, 720],
] as const)(
  'rolls %s on fixed elapsed-time boundaries without changing daily energy',
  (key, seconds, count) => {
    const width = seconds * 1000
    const history = createHistory('UTC')
    history.record([frame(-1000), frame(100), frame(700, 10000), frame(1400, -200)])

    const today = history.summary(1400).today
    const result = history.summary(1400, key)
    expect(result.today).toEqual(today)
    expect(result.history).toHaveLength(count)
    expect(result.history[0].at).toBe(-(count - 1) * width)
    expect(result.history.at(-1)).toMatchObject({
      at: 0,
      grid: -200,
      min: { grid: -200 },
      max: { grid: 10000 },
    })

    history.record([frame(width + 500, 0)])
    const shifted = history.summary(width + 500, key)
    expect(shifted.history[0].at).toBe(-(count - 2) * width)
    expect(shifted.history.at(-1)).toMatchObject({ at: width, grid: 0 })
  },
)

test('recent and compacted hours agree on extrema, last valid values and gaps', () => {
  const hour = 3_600_000
  const history = createHistory('UTC')
  const values = [frame(100, -10), frame(350_000, 15_000), frame(900_000, 0)]
  const end = 28 * hour

  history.record([...values, frame(end)])
  const before = history.summary(end, '30d')
  const pages = history.expire(end)
  expect(pages).toHaveLength(1)
  expect(pages[0]).toHaveLength(12)

  const after = history.summary(end, '30d')
  expect(after).toEqual(before)
  expect(after.history.find((bucket) => bucket.at === 0)).toMatchObject({
    grid: 0,
    min: { grid: -10 },
    max: { grid: 15_000 },
  })
  expect(after.history.find((bucket) => bucket.at === hour)?.grid).toBeNull()

  const restored = createHistory('UTC')
  restored.archive(pages[0])
  restored.record([frame(end)])

  expect(restored.summary(end, '30d')).toEqual(after)
  expect(
    restored.summary(end, '2d').history.find((bucket) => bucket.at === 600_000)?.grid,
  ).toBeNull()
  expect(restored.summary(end, '1h').history.at(-1)?.grid).toBe(1000)
})

test('daily means split signed flow before aggregation, retain zero and repair missing bins', () => {
  const history = createHistory('UTC')
  history.record([frame(0, 9000), frame(1000, -6000), frame(2000, 0), frame(610000)])
  const { dailyPower } = history.summary(610000, '1h')
  expect(dailyPower).toHaveLength(3)
  expect(dailyPower[0]).toEqual({
    at: 0,
    home: 1800,
    solar: 3600,
    imported: 3000,
    exported: 2000,
  })
  expect(dailyPower[1]).toMatchObject({ solar: null, imported: null, exported: null })
  expect(history.summary(610000, '30d').dailyPower).toEqual(dailyPower)

  history.record([frame(313000, -900)])
  expect(history.summary(610000).dailyPower[1]).toMatchObject({ imported: 0, exported: 900 })
})

test.each([
  ['2026-03-08T23:59:59-04:00', 23],
  ['2026-11-01T23:59:59-05:00', 25],
] as const)('daily points end at local midnight around %s', (stamp, hours) => {
  const history = createHistory('America/New_York')
  const end = Date.parse(stamp)
  history.record([frame(end)])
  expect(history.summary(end).dailyPower).toHaveLength(hours * 12)
  history.record([frame(end + 1500, 0)])
  const next = history.summary(end + 1500)
  expect(next.dailyPower).toHaveLength(1)
  expect(next.dailyPower[0].at).toBe(end + 1000)
})

test('an unfinished day is complete through the most recent observation', () => {
  const history = createHistory('UTC')
  history.record([frame(-2000), frame(1000), frame(9000)])
  const result = history.summary(10500)
  expect(result.today.incomplete).toBe(false)
  expect(result.today.solar).toBeCloseTo(0.009)
})

test('inspection snaps to the nearest observed frame and never fills missing values', () => {
  const history = createHistory('UTC')
  history.record([frame(100), { ...frame(2150, 0), home: null }, frame(21000)])
  expect(history.observation(1600, '1h')).toEqual({
    at: 2150,
    home: null,
    solar: 3600,
    battery: -2800,
    grid: 0,
    soc: 70,
  })
  expect(history.observation(550, '3h')?.at).toBe(100)
  expect(history.observation(11000, '1h')).toBeNull()
  expect(history.observation(21001, '1h')).toBeNull()
  history.record([frame(7200000)])
  expect(history.observation(100, '1h')).toBeNull()
  expect(history.observation(100, '3h')?.at).toBe(100)
})
