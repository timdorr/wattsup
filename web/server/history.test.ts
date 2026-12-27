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
  history.record([frame(0), frame(10_000), frame(20_000), frame(30_000)])

  const charging = (row: Reading) => row.battery !== null && row.battery < 0
  const rate = () => history.session(0, 30_000, 300_000, charging)
  const initial = rate()
  expect(initial.coveredMs).toBe(30_000)
  expect(rate()).toBe(initial)

  history.record([{ ...frame(15_000), battery: -5000 }])
  expect(rate().weightedPowerW).toBeLessThan(initial.weightedPowerW)
  expect(history.session(10_000, 30_000, 300_000, charging).coveredMs).toBe(20_000)
  expect(history.session(0, 30_000, 300_000, () => false).coveredMs).toBe(0)
})

test.each([
  { step: 4, spike: 9000, wattHours: 1500, established: false },
  { step: 8, spike: 9000, wattHours: 250, established: false },
  { step: 4, spike: 3000, wattHours: 0, established: false },
  { step: 4, spike: 1000, wattHours: -500, established: true },
])(
  'includes a $spike W reversal every $step samples in both directions',
  ({ step, spike, wattHours, established }) => {
    const hour = 3_600_000
    for (const sign of [1, -1]) {
      const history = createHistory('UTC')
      history.record(
        Array.from({ length: 721 }, (_, i) => ({
          ...frame(i * 5000),
          battery: sign * (i % step === 1 ? spike : -1000),
        })),
      )

      const accepts = (row: Reading) => row.battery !== null && sign * row.battery < 0
      const run = history.session(0, hour, hour, accepts, 100)
      expect(run.coveredMs).toBe(hour)
      expect(run.wattHours).toBeCloseTo(sign * wattHours)
      expect(run.established).toBe(established)

      // The entire window is one cycling session. Its signed rate must
      // match the independent, forward integration of every observation.
      const { batteryEnergy } = history.summary(hour)
      expect(run.weightedPowerW).toBeCloseTo(batteryEnergy.weightedPowerW, 6)
    }
  },
)

test('a recent charge trend cannot override net discharge in a continuing session', () => {
  const hour = 3_600_000
  const history = createHistory('UTC')
  history.record(
    Array.from({ length: 721 }, (_, i) => {
      const spike = i < 480 ? 9000 : 1000
      return { ...frame(i * 5000), battery: i % 4 === 1 ? spike : -1000 }
    }),
  )

  const charging = (row: Reading) => row.battery !== null && row.battery < 0
  const rate = history.session(0, hour, hour, charging, 100)
  expect(rate.wattHours).toBeGreaterThan(0)
  expect(rate.weightedPowerW).toBeLessThan(-100)
  expect(rate.established).toBe(false)
})

test('idle samples on either side of a reversal preserve the full session', () => {
  const history = createHistory('UTC')
  const end = 120_000
  const wattsByAge = new Map([
    [40, 50],
    [60, -2400],
    [80, -75],
  ])
  history.record(
    Array.from({ length: 25 }, (_, i) => ({
      ...frame(end - i * 5000),
      battery: wattsByAge.get(i * 5) ?? 3000,
    })),
  )

  const discharge = (row: Reading) => row.battery !== null && row.battery > 100
  const run = history.session(0, end, 3_600_000, discharge, 100)
  const { batteryEnergy } = history.summary(end)
  expect(run.established).toBe(true)
  expect(run.coveredMs).toBe(end)
  expect(run.wattHours).toBeCloseTo(batteryEnergy.wattHours, 6)
  expect(run.weightedPowerW).toBeCloseTo(batteryEnergy.weightedPowerW, 6)
})
