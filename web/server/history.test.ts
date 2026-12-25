import { expect, test } from 'vitest'

import type { Reading } from '../model.ts'

import { buckets, createHistory, integrate, midnight } from './history.ts'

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
  const chart = buckets(rows, 45_000)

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

  const stalled = history.summary(180_000)

  expect(stalled.today.incomplete).toBe(true)
  expect(stalled.history.at(-1)).toMatchObject({ at: 40_000, home: 1800 })
})
