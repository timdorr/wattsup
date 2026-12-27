import { expect, test } from 'vitest'

import { readings } from './measurements'
import { predictBattery } from './prediction'
import { parseSite } from './site'

const site = parseSite({
  timeZone: 'UTC',
  solar: { wattsPerUnit: 1, inputs: [{ device: 1, registers: [186, 187] }] },
  home: { register: 178, wattsPerUnit: 10, meters: [[1], [2]] },
  grid: { register: 169, wattsPerUnit: 10, meters: [[1, 2]] },
  battery: { register: 190, wattsPerUnit: 1, meters: [[1]], capacityKwh: 153.6 },
  soc: { register: 184, banks: [{ devices: [1, 2] }] },
})

test('calibrates each contribution once and counts a shared meter once', () => {
  const rows = [
    [1, 186, 2000],
    [1, 187, 0],
    [1, 178, 110],
    [2, 178, 120],
    [1, 169, -20],
    [2, 169, -20],
    [1, 190, -500],
    [1, 184, 78],
  ].map(([device_id, register_address, value]) => ({
    time: new Date(1000),
    device_id,
    register_address,
    value,
  }))

  expect(readings(site, rows, 0)[0]).toMatchObject({
    solar: 2000,
    home: 2300,
    grid: -200,
    battery: -500,
    soc: 78,
  })
  expect(readings(site, rows.slice(1), 0)[0]).toMatchObject({ solar: null, home: 2300 })
})

test('signed battery power projects charge to full or discharge to reserve', () => {
  const hour = 3_600_000
  const estimate = (weightedPowerW: number, coveredMs = hour) =>
    predictBattery(site.battery, 78, { weightedPowerW, coveredMs }, hour)

  expect(estimate(-10000)).toMatchObject({
    state: 'charging',
    hoursRemaining: expect.closeTo(3.3792),
  })
  expect(estimate(6000)).toMatchObject({
    state: 'discharging',
    hoursRemaining: expect.closeTo(14.848),
  })
  expect(estimate(6000, hour / 2)).toEqual(estimate(6000))
  expect(estimate(6000, 0).state).toBe('unavailable')
})
