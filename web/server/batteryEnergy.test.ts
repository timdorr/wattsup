import { expect, test } from 'vitest'

import type { Reading } from '../model.ts'
import { rangeSpec } from '../ranges.ts'

import { addBatterySample, emptyBatteryBlock } from './batteryEnergy.ts'
import { createHistory } from './history.ts'
import { predictBattery } from './prediction.ts'
import { readSite } from './site.ts'

const minute = 60_000
const hour = 60 * minute
const { battery } = readSite('site.example.json')

function sample(at: number, watts: number): Reading {
  return {
    at,
    battery: watts,
    solar: 0,
    home: 2000,
    grid: 2000 - watts,
    soc: 70,
    utility: null,
    backup: false,
  }
}

test.each([1, -1])(
  'a sustained change moves the default prediction halfway in five minutes (%i)',
  (sign) => {
    const history = createHistory('UTC')
    const rows: Reading[] = []
    const change = hour - 5 * minute

    // Symmetric one-second ramps approximate a step from 2 kW to 10 kW.
    for (let at = 0; at <= hour; at += 1000) {
      let watts = 2000
      if (at === change) watts = 6000
      if (at > change) watts = 10_000
      rows.push(sample(at, sign * watts))
    }

    history.record(rows)
    const energy = history.summary(hour).batteryEnergy
    expect(energy.coveredMs).toBe(hour)
    expect(energy.wattHours).toBeCloseTo(sign * (2000 + 8000 / 12), 7)
    const recentShare = 0.5 / (1 - 2 ** -12)
    expect(energy.weightedPowerW).toBeCloseTo(sign * (2000 + 8000 * recentShare), 1)
    expect(predictBattery(battery, 70, energy, hour)).toMatchObject({
      state: sign > 0 ? 'discharging' : 'charging',
      averagePowerKw: expect.closeTo(sign * 6, 2),
    })
  },
)

test('a short load spike has limited influence and idle periods still count', () => {
  const history = createHistory('UTC')
  history.record(
    Array.from({ length: 3601 }, (_, i) => sample(i * 1000, i === 3599 ? 20_000 : 0)),
  )
  const energy = history.summary(hour).batteryEnergy
  expect(energy.coveredMs).toBe(hour)
  expect(energy.weightedPowerW).toBeGreaterThan(40)
  expect(energy.weightedPowerW).toBeLessThan(50)
  expect(predictBattery(battery, 70, energy, hour).state).toBe('holding')
})

test('elapsed time determines weight even with irregular sampling and gaps', () => {
  const history = createHistory('UTC')

  // Equal durations one half-life apart have a weight ratio of 1:2.
  history.record([
    sample(0, -6000),
    sample(9000, -6000),
    sample(25_000, 3000),
    sample(34_000, 3000),
  ])
  const energy = history.summary(34_000, '5m').batteryEnergy
  expect(energy.coveredMs).toBe(18_000)
  expect(energy.weightedPowerW).toBeCloseTo(0, 8)
  expect(predictBattery(battery, 70, energy, 5 * minute).state).toBe('unavailable')
})

test.each(['5m', '15m', '30m', '1h', '3h', '6h'] as const)(
  '%s integrates a linear ramp independently of sampling density and block boundaries',
  (key) => {
    const { windowMs } = rangeSpec(key)
    const start = 2 * hour + 3700
    const end = start + windowMs

    // Numerical integration at evenly spaced midpoints is independent of
    // the analytic ramp integral and of the cached block implementation.
    const count = 20_000
    let sum = 0
    let weights = 0
    const watts = (fraction: number) => -4000 + 12_000 * fraction

    for (let i = 0; i < count; i++) {
      const fraction = (i + 0.5) / count
      const weight = 2 ** (12 * (fraction - 1))
      sum += watts(fraction) * weight
      weights += weight
    }

    for (const step of [2000, 13_000]) {
      const history = createHistory('UTC')
      const rows: Reading[] = []

      for (let at = start - 1300; at < end; at += step) {
        rows.push(sample(at, watts((at - start) / windowMs)))
      }
      rows.push(sample(end, watts(1)))
      history.record(rows)

      const result = history.summary(end, key).batteryEnergy
      expect(result.coveredMs).toBe(windowMs)
      expect(result.wattHours).toBeCloseTo((2000 * windowMs) / hour, 6)
      expect(result.weightedPowerW).toBeCloseTo(sum / weights, 4)
    }
  },
)

test('windows share raw readings but recalculate their own decay after backfill', () => {
  const history = createHistory('UTC')
  const rows: Reading[] = []

  for (let at = 0; at <= hour; at += 10_000) {
    rows.push(sample(at, at < hour - 2 * minute ? 5000 : -8000))
  }

  history.record(rows)
  const before = history.summary(hour, '15m').batteryEnergy
  expect(before.weightedPowerW).toBeLessThan(0)
  expect(history.summary(hour, '1h').batteryEnergy.weightedPowerW).toBeGreaterThan(0)

  // Repair a closed block near its end. Compare with a direct replay.
  const repair = sample(hour - 5 * minute - 5000, -30_000)
  history.record([repair])
  const after = history.summary(hour, '15m').batteryEnergy
  expect(after.weightedPowerW).toBeLessThan(before.weightedPowerW)

  const direct = emptyBatteryBlock(hour, 15 * minute)
  for (const row of [...rows, repair].sort((a, b) => a.at - b.at)) {
    addBatterySample(direct, row, hour - 15 * minute)
  }

  expect(after.weightedPowerW).toBeCloseTo(direct.weightedPowerW, 8)
})
