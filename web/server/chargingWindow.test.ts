import { expect, test } from 'vitest'

import type { BatteryPrediction } from '../model.ts'
import { fixture } from '../tests/fixtures.ts'

import { chargingWindow, compareWithWindow } from './chargingWindow.ts'
import { predictBattery } from './prediction.ts'
import { parseSite, readSite } from './site.ts'

const zone = 'America/New_York'
const schedule = { startHour: 23, endHour: 7 }
const at = Date.parse('2026-01-15T19:00:00-05:00')
const cutoff = Date.parse('2026-01-15T23:00:00-05:00')

test('the comparison is optional and requires a valid local schedule', () => {
  const site = readSite('site.example.json')
  expect(site.battery.gridCharging).toEqual(schedule)
  expect(chargingWindow(zone, undefined)(at)).toBeNull()
  for (const gridCharging of [
    { startHour: 23, endHour: 23 },
    { startHour: 24, endHour: 7 },
    { startHour: 0, endHour: -1 },
    { startHour: 19.5, endHour: 20 },
  ]) {
    expect(() => parseSite({ ...site, battery: { ...site.battery, gridCharging } })).toThrow()
  }
})

test('the local window begins at 11 PM and ends at 7 AM, including across midnight', () => {
  const next = chargingWindow(zone, schedule)
  expect(next(at + 12345)).toBe(cutoff)
  expect(next(cutoff - 1)).toBe(cutoff)
  expect(next(cutoff)).toBeNull()
  expect(next(Date.parse('2026-01-16T06:59:59.999-05:00'))).toBeNull()
  expect(next(Date.parse('2026-01-16T07:00:00-05:00'))).toBe(
    Date.parse('2026-01-16T23:00:00-05:00'),
  )
})

test('spring and autumn clock changes use elapsed time to the local tariff boundary', () => {
  const next = chargingWindow(zone, { startHour: 7, endHour: 10 })
  expect(next(Date.parse('2026-03-08T00:30:00-05:00'))).toBe(
    Date.parse('2026-03-08T07:00:00-04:00'),
  )
  expect(next(Date.parse('2026-11-01T00:30:00-04:00'))).toBe(
    Date.parse('2026-11-01T07:00:00-05:00'),
  )
})

const estimate: BatteryPrediction = {
  state: 'discharging',
  averagePowerKw: 10,
  hoursRemaining: 4,
  remainingKwh: 40,
  targetSoc: 20,
}

test.each([-0.001, 0, 2])(
  'compares unrounded time to reserve with the cutoff (%s h)',
  (offset) => {
    const row = { ...fixture('evening').reading!, at: at + 1000, socAt: at }
    const result = compareWithWindow({ ...estimate, hoursRemaining: 4 + offset }, row, cutoff)
    expect(result).toMatchObject({
      gridCharge: { startsAt: cutoff, marginHours: expect.closeTo(offset, 8) },
    })
  },
)

test('projects total SOC from the measured percentage and weighted discharge power', () => {
  const { battery } = readSite('site.example.json')
  const row = { ...fixture('evening').reading!, soc: 70.5, socAt: at, at: at + 3000 }
  const hour = 3_600_000
  const energy = { weightedPowerW: 9600, coveredMs: hour }
  const prediction = predictBattery({ ...battery, capacityKwh: 153.6 }, row.soc, energy, hour)

  // Four hours at 9.6 kW consumes 38.4 kWh, or 25 percentage points.
  expect(compareWithWindow(prediction, row, cutoff)).toMatchObject({
    gridCharge: { projectedSoc: expect.closeTo(45.5, 8) },
  })
})

test('the projected percentage stops at the configured reserve and preserves a shortfall', () => {
  const row = { ...fixture('evening').reading!, soc: 55 }
  const prediction = { ...estimate, targetSoc: 25, hoursRemaining: 3 }

  expect(compareWithWindow(prediction, row, cutoff)).toMatchObject({
    gridCharge: { projectedSoc: 25, marginHours: -1 },
  })
})

test('only a present discharge and a net discharge estimate can display a comparison', () => {
  const row = fixture('evening').reading!
  for (const battery of [-12000, -1, 0, null]) {
    expect(compareWithWindow(estimate, { ...row, battery }, cutoff)).toBe(estimate)
  }
  for (const state of ['unavailable', 'holding', 'full', 'reserve', 'charging'] as const) {
    const prediction = { ...estimate, state }
    expect(compareWithWindow(prediction, row, cutoff)).toBe(prediction)
  }
  expect(compareWithWindow(estimate, { ...row, soc: null }, cutoff)).toBe(estimate)
  expect(compareWithWindow(estimate, row, at)).toBe(estimate)
  expect(compareWithWindow(estimate, row, null)).toBe(estimate)
  expect(compareWithWindow(estimate, null, cutoff)).toBe(estimate)
})
