import { describe, expect, test } from 'vitest'

import { predictBattery } from './prediction.ts'
import { parseSite, readSite } from './site.ts'

const hour = 3_600_000
const site = readSite('site.example.json')
const { battery } = site

function atPower(soc: number | null, watts: number) {
  return predictBattery(battery, soc, { wattHours: watts, coveredMs: hour }, hour)
}

describe('full capacity and SOC limits', () => {
  const meter = { register: 190, wattsPerUnit: 1, meters: [[1], [2]] }

  test('bank weights do not implicitly enable prediction on an existing site', () => {
    const legacy = parseSite({
      ...site,
      battery: meter,
      soc: {
        register: 184,
        banks: [
          { devices: [1], usableKwh: 10 },
          { devices: [2], usableKwh: 30 },
        ],
      },
    })

    expect(legacy.battery).toEqual({
      ...meter,
      minimumSoc: 20,
      maximumSoc: 100,
      deadbandW: 100,
    })
    const energy = { wattHours: -5000, coveredMs: hour }
    expect(predictBattery(legacy.battery, 65, energy, hour)).toEqual({ state: 'unavailable' })
  })

  test('accepts a zero reserve and an explicitly disabled deadband', () => {
    const settings = { ...meter, capacityKwh: 20, minimumSoc: 0, deadbandW: 0 }
    const custom = parseSite({ ...site, battery: settings }).battery

    const energy = { wattHours: 50, coveredMs: hour }
    expect(predictBattery(custom, 25, energy, hour)).toMatchObject({
      state: 'discharging',
      targetSoc: 0,
      remainingKwh: 5,
    })
  })

  test.each([
    { capacityKwh: 0 },
    { capacityKwh: -1 },
    { capacityKwh: Infinity },
    { minimumSoc: -1 },
    { maximumSoc: 101 },
    { minimumSoc: 45, maximumSoc: 45 },
    { maximumSoc: 19 },
    { deadbandW: -1 },
    { deadbandW: Infinity },
  ])('rejects invalid battery settings %j', (settings) => {
    expect(() => parseSite({ ...site, battery: { ...meter, ...settings } })).toThrow()
  })
})

describe('battery prediction', () => {
  test.each([
    [78, -10, 'charging', 100, 33.792, 3.3792],
    [78, 6, 'discharging', 20, 89.088, 14.848],
    [78, -20, 'charging', 100, 33.792, 1.6896],
    [100, 4, 'discharging', 20, 122.88, 30.72],
  ] as const)(
    'from %i%% with a signed average of %i kW',
    (soc, averagePowerKw, state, targetSoc, energy, hours) => {
      expect(atPower(soc, averagePowerKw * 1000)).toEqual({
        state,
        averagePowerKw,
        targetSoc,
        remainingKwh: expect.closeTo(energy, 10),
        hoursRemaining: expect.closeTo(hours, 10),
      })
    },
  )

  test('uses the net signed energy and preserves fractional aggregate SOC', () => {
    // Two hours at -10 kW followed by one hour at +5 kW.
    const energy = { wattHours: -15_000, coveredMs: 3 * hour }
    const custom = { ...battery, capacityKwh: 40, maximumSoc: 90 }

    expect(predictBattery(custom, 62.5, energy, 3 * hour)).toEqual({
      state: 'charging',
      averagePowerKw: -5,
      targetSoc: 90,
      remainingKwh: 11,
      hoursRemaining: 2.2,
    })
  })

  test('requires 90% coverage and divides by the actual covered duration', () => {
    const energy = { wattHours: 4500, coveredMs: 0.9 * hour }
    const short = { ...energy, coveredMs: energy.coveredMs - 1 }

    expect(predictBattery(battery, 50, energy, hour)).toMatchObject({ averagePowerKw: 5 })
    expect(predictBattery(battery, 50, short, hour).state).toBe('unavailable')
    expect(predictBattery(battery, 50, energy, 7 * 24 * hour).state).toBe('unavailable')
  })

  test.each([
    [78, -100, 'holding'],
    [78, 0, 'holding'],
    [78, 100, 'holding'],
    [78, 100.01, 'discharging'],
    [78, -100.01, 'charging'],
    [100, 0, 'full'],
    [100, -1000, 'full'],
    [100, 1000, 'discharging'],
    [20, 0, 'reserve'],
    [10, 1000, 'reserve'],
    [20, -1000, 'charging'],
    [null, -1000, 'unavailable'],
    [101, -1000, 'unavailable'],
    [-1, 1000, 'unavailable'],
    [75, Infinity, 'unavailable'],
  ] as const)('from %s%% at %s W returns %s', (soc, watts, state) => {
    expect(atPower(soc, watts).state).toBe(state)
  })

  test('uses the configured reserve, maximum and deadband', () => {
    const custom = { ...battery, minimumSoc: 30, maximumSoc: 80, deadbandW: 500 }
    const charging = { wattHours: -1000, coveredMs: hour }
    const idle = { wattHours: 450, coveredMs: hour }
    const discharging = { wattHours: 1000, coveredMs: hour }

    expect(predictBattery(custom, 82, charging, hour).state).toBe('full')
    expect(predictBattery(custom, 45, idle, hour).state).toBe('holding')
    expect(predictBattery(custom, 28, discharging, hour).state).toBe('reserve')
    expect(predictBattery(custom, 82, discharging, hour)).toMatchObject({
      state: 'discharging',
      targetSoc: 30,
      remainingKwh: expect.closeTo(79.872, 10),
    })
  })
})
