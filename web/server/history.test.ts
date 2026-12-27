import { expect, test } from 'vitest'

import type { Reading } from '../app/model'

import { createHistory, integrate } from './history'

function frame(at: number, grid = 1000): Reading {
  return {
    at,
    solar: 3600,
    home: 1800,
    battery: -2800,
    soc: 70,
    grid,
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

test('viewers share a session until a repair changes its measurements', () => {
  const history = createHistory('UTC')
  history.record([0, 10_000, 20_000, 30_000].map((at) => ({ ...frame(at, 0), solar: 4600 })))

  const rate = () => history.session(0, 30_000, 300_000, 'solar', 100)
  const initial = rate()
  expect(initial.coveredMs).toBe(30_000)
  expect(rate()).toBe(initial)

  history.record([{ ...frame(15_000, 0), battery: -5000, solar: 6800 }])
  expect(rate().weightedPowerW).toBeLessThan(initial.weightedPowerW)
  expect(history.session(10_000, 30_000, 300_000, 'solar', 100).coveredMs).toBe(20_000)
  expect(history.session(0, 30_000, 300_000, 'discharge', 100).coveredMs).toBe(0)
})

test('signed session energy includes brief reversals and idle power in both directions', () => {
  const cadence = 1350
  const end = 24 * cadence
  const cycle = [-2000, -2000, -2000, 0, -2000, 9000]

  for (const sign of [1, -1]) {
    const history = createHistory('UTC')
    const rows = Array.from({ length: 25 }, (_, i) => {
      const battery = sign * cycle[i % cycle.length]
      return { ...frame(end - i * cadence, 0), solar: 12_000, home: 12_000 + battery, battery }
    })
    history.record(rows)

    const mode = sign > 0 ? 'solar' : 'discharge'
    const rate = history.session(0, end, 300_000, mode, 100)
    expect(rate.coveredMs).toBe(end)
    // Four cycles at 1.35 seconds per sample deliver 1.5 Wh net.
    expect(rate.wattHours).toBeCloseTo(sign * 1.5)
    expect(rate.weightedPowerW).toBeCloseTo(
      history.summary(end, '5m').batteryEnergy.weightedPowerW,
    )
    expect(rate.established).toBe(false)
  }
})
