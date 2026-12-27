import { expect, test } from 'vitest'

import type { Grid, Reading, Values } from '../app/model'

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

// Run the same aligned frames through the rolling history and session estimates.
function fixture(now: number, values: Values, previous = values, seconds = 3600) {
  const history = createHistory(zone)
  const rows: Reading[] = []
  for (let i = 3600; i >= 0; i -= 5) {
    rows.push({ at: now - i * 1000, ...(i <= seconds ? values : previous) })
  }
  history.record(rows)

  const predict = createPredictor(zone, battery, history.session)
  const reading = rows.at(-1)!
  const { batteryEnergy } = history.summary(now)
  const defaults = {
    now,
    reading,
    grid,
    batteryEnergy,
    windowMs: hour,
    staleMs: 8000,
    soc: reading.soc,
    overnight: schedule,
  }

  return (overrides: Partial<Parameters<typeof predict>[0]> = {}) =>
    predict({ ...defaults, ...overrides })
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
  const idle = { ...discharge, soc: 90, battery: 20 }
  const predict = fixture(evening, idle)
  expect(predict()).toMatchObject({
    state: 'holding',
    gridCharge: { projectedSoc: 90, marginHours: null, expected: 'no', requiredChargeKwh: 0 },
  })
  expect(
    predict({ batteryEnergy: { coveredMs: 0.89 * hour, weightedPowerW: 20, wattHours: 17.8 } }),
  ).toEqual({ state: 'unavailable' })
  expect(fixture(evening, idle, { ...idle, soc: 92 }, 20)()).toEqual({ state: 'holding' })
  expect(fixture(evening, { ...idle, solar: 3500 })()).toEqual({ state: 'holding' })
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

test('legacy profiles keep the static reserve comparison and charge toward maximum', () => {
  const legacy = { overnight: undefined }
  expect(fixture(midnight, charge)(legacy)).toMatchObject({ state: 'charging', targetSoc: 100 })
  const comparison = fixture(evening, discharge)(legacy)?.gridCharge
  expect(comparison).toMatchObject({ startsAt: start, projectedSoc: 81 })
  expect(comparison).not.toHaveProperty('expected')
  expect(fixture(evening, { ...discharge, battery: 0 })(legacy)).toEqual({ state: 'holding' })
})
