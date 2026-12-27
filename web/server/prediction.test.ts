import { expect, test } from 'vitest'

import type { Grid, Reading, Values } from '../app/model'
import { predictionRange, rangeSpec, type RangeKey } from '../app/ranges'

import { chargingWindow } from './chargingWindow'
import { createHistory } from './history'
import { createPredictor } from './prediction'
import type { Site } from './site'

const zone = 'America/New_York'
const hour = 3_600_000
const evening = Date.parse('2025-02-07T21:00:00-05:00')
const midnight = evening + 3 * hour
const start = midnight - hour

const battery: Site['battery'] = {
  register: 190,
  wattsPerUnit: 1,
  meters: [[1]],
  capacityKwh: 153.6,
  minimumSoc: 20,
  maximumSoc: 100,
  deadbandW: 100,
  gridCharging: { startHour: 23, endHour: 7 },
}

const grid: Grid = {
  state: 'up',
  since: null,
  lastDown: null,
  unavailableSince: null,
  lastGood: null,
  outages: [],
}

const schedule = {
  state: 'ready' as const,
  startMinute: 23 * 60,
  endMinute: 7 * 60,
  targetSoc: 85,
  permitted: true,
  observedAt: midnight - 1000,
  expiresAt: midnight + 24 * hour,
}

const discharge = { soc: 86, battery: 3840, home: 3940, solar: 0, grid: 100 }
const charge = { soc: 62, battery: -18_600, home: 4000, solar: 0, grid: 22_600 }
const solar = { soc: 85, battery: -5000, home: 4000, solar: 9000, grid: 0 }
const idle = { soc: 88, battery: 0, home: 4000, solar: 0, grid: 4000 }
const highLoad = { ...discharge, battery: 6000, home: 6100 }

// Run the same aligned frames through the rolling history and session estimates.
function timeline(
  now: number,
  sample: (secondsAgo: number) => Values | null,
  range: RangeKey = '1h',
  cadenceMs = 5000,
) {
  const history = createHistory(zone)
  const { windowMs } = rangeSpec(predictionRange(range))
  const rows: Reading[] = []
  for (let i = Math.floor(windowMs / cadenceMs); i >= 0; i--) {
    const ageMs = i * cadenceMs
    const values = sample(ageMs / 1000)
    if (values) rows.push({ at: now - ageMs, ...values })
  }

  history.record(rows)

  const predict = createPredictor(zone, battery, history.session)
  const reading = rows.at(-1)!
  const { batteryEnergy } = history.summary(now, range)
  const defaults = {
    now,
    reading,
    grid,
    batteryEnergy,
    windowMs,
    staleMs: 8000,
    soc: reading.soc,
    overnight: schedule,
  }

  return (overrides: Partial<Parameters<typeof predict>[0]> = {}) =>
    predict({ ...defaults, ...overrides })
}

function fixture(
  now: number,
  values: Values,
  previous = values,
  seconds = 3600,
  range: RangeKey = '1h',
) {
  return timeline(now, (age) => (age <= seconds ? values : previous), range)
}

test('matches minute boundaries and updates the cached local window across midnight', () => {
  const window = chargingWindow(zone)
  const changed = { startMinute: 23 * 60 + 15, endMinute: 6 * 60 + 45 }
  const startsAt = start + 15 * 60_000
  const endsAt = midnight + 6.75 * hour
  expect(window(start, schedule)).toMatchObject({ active: true })
  expect(window(startsAt - 1, changed)).toMatchObject({ active: false, startsAt })
  expect(window(startsAt, changed)).toEqual({ active: true, startsAt, endsAt })
  expect(window(midnight, changed)).toEqual({ active: true, startsAt, endsAt })
  expect(window(endsAt, changed)).toMatchObject({
    active: false,
    startsAt: startsAt + 24 * hour,
  })

  expect(window(midnight, { startMinute: 0, endMinute: 1 })).toEqual({
    active: true,
    startsAt: midnight,
    endsAt: midnight + 60_000,
  })
})

test.each([
  ['2025-03-09T00:00:00-05:00', 7],
  ['2025-11-02T00:00:00-04:00', 9],
])('accounts for the DST transition on %s', (date, hours) => {
  const window = chargingWindow(zone)
  const startsAt = Date.parse(date) - hour
  expect(window(startsAt, schedule)).toEqual({
    active: true,
    startsAt,
    endsAt: startsAt + hours * hour,
  })
})

test('a local charging period entirely skipped in spring next opens the following day', () => {
  const window = chargingWindow(zone)
  const now = Date.parse('2025-03-08T03:00:00-05:00')
  expect(window(now, { startMinute: 130, endMinute: 150 })).toMatchObject({
    active: false,
    startsAt: Date.parse('2025-03-10T02:10:00-04:00'),
  })
})

test.each([
  [86, 81, 'yes', 6.144],
  [92, 87, 'no', 0],
  [89, 84, 'near', 1.536],
  [91, 86, 'near', 0],
])(
  'projects reserve and initial charge separately at %i percent',
  (soc, projectedSoc, expected, required) => {
    const predict = fixture(evening, { ...discharge, soc })
    expect(predict()).toMatchObject({
      state: 'discharging',
      targetSoc: 20,
      averagePowerKw: 3.84,
      gridCharge: {
        startsAt: start,
        projectedSoc: expect.closeTo(projectedSoc),
        expected,
        requiredChargeKwh: expect.closeTo(required, 5),
      },
    })
    expect(predict()?.gridCharge?.marginHours).toBeGreaterThan(0)
  },
)

test('remaining runtime can fall short while projected SOC stays at reserve', () => {
  const predict = fixture(evening, { ...discharge, soc: 21 })
  expect(predict()?.gridCharge).toMatchObject({
    projectedSoc: 20,
    expected: 'yes',
    marginHours: expect.closeTo(-1.6),
    requiredChargeKwh: expect.closeTo(99.84),
  })
})

test('near-idle evenings project the current SOC only with adequate coverage and low generation', () => {
  const steady = { ...idle, soc: 90, battery: 20 }
  const predict = fixture(evening, steady)
  expect(predict()).toMatchObject({
    state: 'holding',
    gridCharge: { projectedSoc: 90, marginHours: null, expected: 'no', requiredChargeKwh: 0 },
  })
  expect(
    predict({ batteryEnergy: { coveredMs: 0.89 * hour, weightedPowerW: 20, wattHours: 17.8 } }),
  ).toEqual({ state: 'unavailable' })
  expect(fixture(evening, steady, { ...steady, soc: 92 }, 20)()).toEqual({ state: 'holding' })
  expect(fixture(evening, { ...steady, solar: 3500 })()).toEqual({ state: 'holding' })
})

test('solar production still allows a net discharge projection to the next window', () => {
  const netDischarge = { ...discharge, home: 7440, solar: 3500 }

  for (const previous of [netDischarge, solar]) {
    const predict = fixture(evening, netDischarge, previous, 60)
    expect(predict()?.gridCharge).toEqual({
      startsAt: start,
      projectedSoc: expect.closeTo(81),
      marginHours: expect.closeTo(24.4),
    })
  }

  expect(fixture(evening, solar)()?.gridCharge).toBeUndefined()
})

test.each(['5m', '1h', '6h'] as const)(
  'direction changes stay independent of the old %s average',
  (range) => {
    const eveningLoad = { ...discharge, soc: 88 }
    const fullWindow = rangeSpec(range).windowMs / 1000
    const durations = [20, 30, 60, 345, 355, 370, 600, 1200, fullWindow]
    for (const seconds of durations) {
      const draining = fixture(evening, eveningLoad, solar, seconds, range)()
      const charging = fixture(evening, solar, eveningLoad, seconds, range)()
      if (seconds < 30) {
        expect.soft(draining).not.toHaveProperty('hoursRemaining')
        expect.soft(charging).not.toHaveProperty('hoursRemaining')
        continue
      }

      expect.soft(draining, `${seconds}s into discharge`).toMatchObject({
        state: 'discharging',
        averagePowerKw: expect.closeTo(3.84),
        targetSoc: 20,
        gridCharge: {
          projectedSoc: expect.closeTo(83),
          marginHours: expect.closeTo(25.2),
          expected: 'yes',
          requiredChargeKwh: expect.closeTo(3.072),
        },
      })
      expect.soft(charging, `${seconds}s into solar`).toMatchObject({
        state: 'charging',
        averagePowerKw: expect.closeTo(-5),
        targetSoc: 100,
      })
    }
  },
)

test('rounded SOC can change during a session without masking a reversal', () => {
  for (const [recent, prior] of [
    [discharge, solar],
    [solar, discharge],
  ]) {
    // Work backwards from 88% after 20 minutes in the new direction.
    const predict = timeline(evening, (age) => {
      const seconds = Math.min(age, 1200)
      const kwh = (recent.battery * seconds + prior.battery * (age - seconds)) / 3_600_000
      const soc = Math.round(88 + (kwh / 153.6) * 100)
      return { ...(age <= 1200 ? recent : prior), soc }
    })
    expect(predict()).toMatchObject({
      averagePowerKw: expect.closeTo(recent.battery / 1000),
      targetSoc: recent.battery > 0 ? 20 : 100,
    })
  }
})

test('a long chart keeps the six-hour rate while short windows emphasize recent changes', () => {
  const recent = (age: number) => (age <= 1800 ? discharge : highLoad)
  const forecast = (range: RangeKey) => timeline(evening, recent, range)()
  expect(forecast('5m')).toMatchObject({ averagePowerKw: expect.closeTo(3.84) })

  const long = forecast('6h')
  expect(long).toMatchObject({ averagePowerKw: expect.closeTo(4.92, 2) })
  expect(forecast('30d')).toEqual(long)
})

test.each([-1, 0, 1])(
  'stable %i W replaces earlier charge and discharge rates only after a measured hold',
  (watts) => {
    for (const prior of [highLoad, solar, charge]) {
      for (const soc of [88, 82]) {
        const steady = { ...idle, soc, battery: watts }
        const pending = fixture(evening, steady, { ...prior, soc }, 20)()
        expect(pending?.state).not.toBe('holding')
        expect(pending?.gridCharge).toBeUndefined()

        expect(fixture(evening, steady, { ...prior, soc }, 60)()).toMatchObject({
          state: 'holding',
          gridCharge: {
            projectedSoc: soc,
            marginHours: null,
            expected: soc > 85 ? 'no' : 'yes',
          },
        })
      }
    }
  },
)

test.each(['5m', '1h', '6h'] as const)('idle transitions respect the %s range', (range) => {
  for (const moving of [discharge, solar]) {
    const fullWindow = rangeSpec(range).windowMs / 1000
    for (const seconds of [0, 20, 30, 60, 345, 355, 370, 600, 1200, fullWindow]) {
      const starting = fixture(evening, moving, idle, seconds, range)()
      const stopping = fixture(evening, idle, moving, seconds, range)()
      if (seconds < 30) {
        expect(starting).not.toHaveProperty('hoursRemaining')
        expect(stopping?.state).not.toBe('holding')
        expect(stopping?.gridCharge).toBeUndefined()
        continue
      }

      expect(starting).toMatchObject({
        averagePowerKw: expect.closeTo(moving.battery / 1000),
        targetSoc: moving.battery > 0 ? 20 : 100,
      })
      expect(stopping).toMatchObject({
        state: 'holding',
        gridCharge: { projectedSoc: 88, expected: 'no', requiredChargeKwh: 0 },
      })
    }
  }
})

test.each([84, 85, 86])('a steady %i%% retains the target uncertainty band', (soc) => {
  const predict = fixture(evening, { ...idle, soc }, highLoad, 60)
  expect(predict()?.gridCharge).toMatchObject({
    projectedSoc: soc,
    expected: 'near',
    requiredChargeKwh: expect.closeTo(Math.max(0, 85 - soc) * 1.536),
  })
})

test('brief fluctuations and a one-point rounding change can still represent a steady SOC', () => {
  const predict = timeline(evening, (age) => {
    if (age > 60) return { ...discharge, soc: 89 }
    return { ...idle, soc: age >= 20 ? 89 : 88, battery: age % 10 === 0 ? -80 : 80 }
  })
  expect(predict()).toMatchObject({
    state: 'holding',
    gridCharge: { projectedSoc: 88, expected: 'no' },
  })
})

// Three 1 kW observations in one direction, then 9 kW in the other.
// Integrate backwards from 88% so the rounded SOC follows the measured load.
function cyclingLoad(sign: number, cadenceMs: number) {
  const solar = sign > 0 ? 3000 : 12_000
  return (age: number) => {
    const step = Math.round((age * 1000) / cadenceMs)
    const phase = step % 4
    const battery = sign * (phase === 3 ? 9000 : -1000)
    const home = solar + 50 + battery

    // Each cycle integrates to 6 kW × cadence. The partial cycle uses
    // the mean of adjacent samples for each of its completed intervals.
    const cycles = Math.floor(step / 4)
    const partial = [0, -1, -2, 2][phase]
    const kwh = (sign * (6 * cycles + partial) * cadenceMs) / hour
    const soc = Math.round(88 + (100 * kwh) / 153.6)
    return { solar, home, grid: 50, battery, soc }
  }
}

test.each(['5m', '1h', '6h'] as const)(
  'repeated reversals cannot produce an opposite ETA over %s',
  (range) => {
    const noon = midnight + 12 * hour
    for (const cadence of [5000, 1350]) {
      for (const sign of [1, -1]) {
        const result = timeline(noon, cyclingLoad(sign, cadence), range, cadence)()
        expect(result).not.toHaveProperty('hoursRemaining')
        expect(result?.gridCharge).toBeUndefined()
      }
    }
  },
)

test('a sustained change after cycling establishes a fresh rate in either direction', () => {
  const noon = midnight + 12 * hour
  for (const cadence of [5000, 1350]) {
    for (const sign of [1, -1]) {
      const cycle = cyclingLoad(sign, cadence)

      // Stop the spikes entirely, or settle in the opposite direction
      // from the light-load readings that closed the cycling period.
      for (const next of [cycle(0), sign === 1 ? discharge : solar]) {
        const predict = timeline(
          noon,
          (age) => (age <= 60 ? { ...next, soc: 88 } : cycle(age - 60)),
          '1h',
          cadence,
        )
        expect(predict()).toMatchObject({
          averagePowerKw: expect.closeTo(next.battery / 1000),
          targetSoc: next.battery < 0 ? 100 : 20,
        })
      }
    }
  }
})

test('alternating idle and discharge readings cannot establish both sessions', () => {
  for (const offset of [0, 5]) {
    const predict = timeline(evening, (age) =>
      (age + offset) % 10 === 0 ? idle : { ...discharge, soc: idle.soc },
    )
    expect(predict()).toEqual({ state: 'unavailable' })
  }
})

test.each([1350, 5000])(
  'idle readings can change the net direction at %i ms cadence',
  (cadence) => {
    const watts = [-2000, -2000, -2000, 0, -2000, 9000]
    const predict = timeline(
      midnight + 12 * hour,
      (age) => {
        const battery = watts[Math.round((age * 1000) / cadence) % watts.length]
        return { solar: 5000, grid: 0, home: 5000 + battery, battery, soc: 88 }
      },
      '1h',
      cadence,
    )

    // Each cycle discharges more than it charges, despite the latest sample.
    expect(predict()).not.toHaveProperty('hoursRemaining')
  },
)

test.each([1350, 5000])(
  'idle periods reduce the projected discharge at %i ms cadence',
  (cadence) => {
    const watts = [4800, 4800, 4800, 0]
    const predict = timeline(
      start - 4 * hour,
      (age) => {
        const battery = watts[Math.round((age * 1000) / cadence) % watts.length]
        return { solar: 0, grid: 50, home: 50 + battery, battery, soc: 96 }
      },
      '1h',
      cadence,
    )

    expect(predict()).toMatchObject({
      state: 'discharging',
      averagePowerKw: expect.closeTo(3.6, 1),
      gridCharge: {
        startsAt: start,
        projectedSoc: expect.closeTo(86.6, 1),
        expected: 'no',
        requiredChargeKwh: 0,
      },
    })
  },
)

test('an isolated reading inside the deadband does not restart a discharge', () => {
  const predict = timeline(evening, (age) =>
    age === 5 ? { ...discharge, battery: -1 } : discharge,
  )
  expect(predict()).toMatchObject({
    averagePowerKw: expect.closeTo(3.7961255, 6),
    gridCharge: { projectedSoc: expect.closeTo(81.0571) },
  })
})

test('sessions bridge a short pause but require new observations after a longer break', () => {
  const pause = { ...idle, soc: charge.soc }
  for (const interrupted of [pause, { ...charge, battery: null }, null]) {
    const resume = (end: number) =>
      timeline(midnight, (age) => (age >= 10 && age <= end ? interrupted : charge))()

    // Five-second samples put 15s or 20s between the qualifying readings.
    const expectedKw = interrupted === pause ? -18.18237 : -18.6
    expect(resume(15)).toMatchObject({
      targetSoc: 85,
      averagePowerKw: expect.closeTo(expectedKw, 5),
    })
    expect(resume(20)).not.toHaveProperty('hoursRemaining')
  }
})

test('an overnight target uses measured charging power and the actual SOC timestamp', () => {
  const predict = fixture(midnight, charge)
  const reading = { ...charge, at: midnight, socAt: midnight - 1000 }
  const hoursRemaining = 35.328 / 18.6
  expect(Math.round(hoursRemaining * 60)).toBe(114)
  expect(predict({ reading })).toMatchObject({
    state: 'charging',
    averagePowerKw: -18.6,
    targetSoc: 85,
    remainingKwh: expect.closeTo(35.328),
    hoursRemaining: expect.closeTo(hoursRemaining),
    overnight: {
      endsAt: midnight + 7 * hour,
      completionAt: expect.closeTo(reading.socAt + hoursRemaining * hour),
      late: false,
    },
  })

  expect(fixture(midnight + 6 * hour, charge)()).toMatchObject({ overnight: { late: true } })
  expect(fixture(midnight + 7 * hour, charge)()).toEqual({ state: 'unavailable' })
})

test('a new AC session waits for readings inside the period and ignores preceding discharge', () => {
  expect(fixture(start + 15_000, charge)()).toEqual({ state: 'calculating' })
  expect(fixture(midnight, charge, discharge, 20)()).toEqual({ state: 'calculating' })

  const predict = fixture(midnight, charge, discharge, 30)
  expect(predict({ overnight: undefined })).toMatchObject({ state: 'discharging' })
  expect(predict()).toMatchObject({ state: 'charging', averagePowerKw: -18.6, targetSoc: 85 })
  expect(predict({ reading: { ...charge, at: midnight, grid: 0 } })).toEqual({
    state: 'calculating',
  })
})

test('a session skips missing frames up to the gap limit and deduplicates meter timestamps', () => {
  const history = createHistory(zone)
  const samples = [0, 10, 20, 30].map((second) => ({ ...charge, at: second * 1000 }))
  const accepted = (row: Reading) => (row.grid === null ? null : row.grid > 0)
  history.record([
    ...samples,
    { ...charge, at: 25_000, grid: null },
    { ...charge, at: 31_000, batteryAt: 30_000 },
  ])
  expect(history.session(0, 31_000, hour, accepted).coveredMs).toBe(30_000)
  history.record([{ ...charge, at: 50_000 }])
  expect(history.session(0, 50_000, hour, accepted).coveredMs).toBe(0)
})

test('a continuous session retains the exponential weighting for each range', () => {
  const history = createHistory(zone)
  const samples = Array.from({ length: 361 }, (_, i) => ({
    ...charge,
    at: start + i * 10_000,
    battery: i < 345 ? -18_600 : -5000,
  }))
  history.record(samples)

  const run = history.session(start, midnight, hour, () => true)
  const short = history.session(start, midnight, 300_000, () => true)
  expect(run.weightedPowerW).toBeCloseTo(
    history.summary(midnight).batteryEnergy.weightedPowerW,
    6,
  )
  expect(short.weightedPowerW).toBeCloseTo(
    history.summary(midnight, '5m').batteryEnergy.weightedPowerW,
    6,
  )
  expect(short.weightedPowerW).toBeGreaterThan(run.weightedPowerW)
})

test('confirmed settings immediately change the destination without resetting the session', () => {
  const predict = fixture(midnight, charge)
  const target = (targetSoc: number) => predict({ overnight: { ...schedule, targetSoc } })
  expect(target(85)).toMatchObject({ targetSoc: 85 })
  expect(target(95)).toMatchObject({ targetSoc: 95, remainingKwh: expect.closeTo(50.688) })
  expect(target(100)).toMatchObject({ targetSoc: 100, overnight: { late: false } })
  expect(target(70)).toMatchObject({ targetSoc: 70, remainingKwh: expect.closeTo(12.288) })
  expect(target(60)).toEqual({ state: 'reached' })

  const stopped = fixture(midnight, { ...charge, soc: 85, battery: 0 }, charge, 5)
  expect(stopped()).toEqual({ state: 'reached' })
  expect(stopped({ overnight: { ...schedule, targetSoc: 95 } })).toEqual({ state: 'waiting' })
  expect(fixture(midnight, discharge)({ overnight: { ...schedule, targetSoc: 95 } })).toEqual({
    state: 'waiting',
  })
})

test('solar charging goes to full regardless of the AC target, including at sunrise', () => {
  const predict = fixture(midnight + 12 * hour, solar)
  expect(predict()).toMatchObject({ state: 'charging', targetSoc: 100 })
  expect(predict({ overnight: { ...schedule, targetSoc: 95 } })).toMatchObject({
    targetSoc: 100,
  })
  expect(predict({ overnight: { state: 'stale' } })).toMatchObject({ targetSoc: 100 })

  for (const prior of [charge, discharge]) {
    const morning = fixture(midnight + 6 * hour, solar, prior, 40)
    expect(morning()).toMatchObject({ state: 'charging', targetSoc: 100, averagePowerKw: -5 })
    expect(morning()).not.toHaveProperty('overnight')
  }
})

test('solar at dawn sheds the overnight rate even when the schedule is uncertain', () => {
  const predict = fixture(midnight + 6 * hour, solar, charge, 40)
  const starting = fixture(midnight + 6 * hour, solar, charge, 20)
  for (const overnight of [
    schedule,
    { ...schedule, permitted: false },
    { state: 'stale' },
    { state: 'uncertain' },
    { state: 'unavailable' },
  ] as const) {
    expect(starting({ overnight })).toEqual({ state: 'calculating' })
    expect(predict({ overnight })).toMatchObject({
      state: 'charging',
      averagePowerKw: -5,
      targetSoc: 100,
      hoursRemaining: expect.closeTo(4.608),
    })
  }
})

test('at dawn only a clear solar surplus warrants a projection to full', () => {
  const now = midnight + 6.75 * hour
  const importing = { soc: 65, battery: -2500, solar: 3000, home: 6000, grid: 5500 }
  expect(fixture(now, importing)()).toMatchObject({
    state: 'charging',
    averagePowerKw: -2.5,
    targetSoc: 85,
    remainingKwh: expect.closeTo(30.72),
    overnight: { late: true },
  })
  const mixed = { ...importing, solar: 7000, grid: 1500 }
  expect(fixture(now, mixed)()).toMatchObject({ targetSoc: 85, overnight: { late: true } })
  expect(fixture(now, { ...mixed, grid: 100 })()).not.toHaveProperty('hoursRemaining')

  const surplus = { ...importing, solar: 9000, grid: -500 }
  expect(fixture(now, surplus)()).toMatchObject({ targetSoc: 100, averagePowerKw: -2.5 })
})

test('missing, uncertain, disabled and stale settings never assume a full AC charge', () => {
  const eveningForecast = fixture(evening, discharge)
  const active = fixture(midnight, charge)
  const transition = fixture(midnight, charge, discharge, 30)
  for (const overnight of [
    { state: 'unavailable' },
    { state: 'uncertain' },
    { state: 'stale' },
    { ...schedule, permitted: false },
    { ...schedule, expiresAt: evening },
  ] as const) {
    expect(eveningForecast({ overnight })).toMatchObject({ state: 'discharging' })
    expect(eveningForecast({ overnight })?.gridCharge).toBeUndefined()
    expect(active({ overnight })).toEqual({ state: 'unavailable' })
    expect(transition({ overnight })).toEqual({ state: 'unavailable' })
  }
})

test('outages and stale measurements suppress AC estimates while preserving observed discharge', () => {
  const outage = { ...grid, state: 'down' as const, since: midnight - 60_000 }
  expect(fixture(midnight, charge)({ grid: outage })).toEqual({ state: 'unavailable' })
  const predict = fixture(midnight, discharge, charge, 60)
  expect(predict({ grid: outage })).toMatchObject({
    state: 'discharging',
    targetSoc: 20,
    averagePowerKw: 3.84,
  })
  expect(fixture(evening, discharge)({ grid: outage })?.gridCharge).toBeUndefined()
  const active = fixture(midnight, charge)
  expect(active({ reading: { ...charge, at: midnight, gridAt: midnight - 9000 } })).toEqual({
    state: 'unavailable',
  })
  expect(active({ reading: { ...charge, at: midnight, batteryAt: midnight - 9000 } })).toEqual({
    state: 'unavailable',
  })
  expect(active({ soc: null })).toEqual({ state: 'unavailable' })
})

test('AC charging after a grid outage uses only the recovered rate and the latest target', () => {
  const resumed = { ...charge, battery: -9000, grid: 13_000 }
  const island = { ...discharge, soc: charge.soc, home: 3840, grid: 0 }
  const restored = (seconds: number) =>
    timeline(midnight, (age) => {
      if (age <= seconds) return resumed
      return age <= seconds + 60 ? island : charge
    })

  // The outage monitor can see a brief interruption between aligned frames.
  const recovered = {
    ...grid,
    outages: [{ start: midnight - 35_000, end: midnight - 20_000 }],
  }
  expect(fixture(midnight, charge)({ grid: recovered })).toEqual({ state: 'calculating' })
  expect(restored(20)()).not.toHaveProperty('hoursRemaining')
  const predict = restored(40)
  expect(predict()).toMatchObject({ averagePowerKw: -9, targetSoc: 85 })
  expect(predict({ overnight: { ...schedule, targetSoc: 95 } })).toMatchObject({
    averagePowerKw: -9,
    targetSoc: 95,
    remainingKwh: expect.closeTo(50.688),
  })
})

test('a short well-sampled session cannot hide insufficient overall coverage', () => {
  for (const values of [discharge, solar, idle]) {
    const forecast = timeline(evening, (age) => (age <= 90 ? values : null))
    expect(forecast()).toEqual({ state: 'unavailable' })
  }
})

test('legacy profiles keep the static reserve comparison and charge toward maximum', () => {
  const legacy = { overnight: undefined }
  expect(fixture(midnight, charge)(legacy)).toMatchObject({ state: 'charging', targetSoc: 100 })
  const comparison = fixture(evening, discharge)(legacy)?.gridCharge
  expect(comparison).toMatchObject({ startsAt: start, projectedSoc: 81 })
  expect(comparison).not.toHaveProperty('expected')
  expect(fixture(evening, { ...discharge, battery: 0 })(legacy)).toEqual({ state: 'holding' })
})
