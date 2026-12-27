import { expect, test } from 'vitest'

import type { Grid, Overnight, Reading, Values } from '../app/model'
import { predictionRange, rangeSpec, type RangeKey } from '../app/ranges'

import { chargingWindow } from './chargingWindow'
import { createHistory } from './history'
import { predictBattery } from './prediction'

const zone = 'America/New_York'
const hour = 3_600_000
const evening = Date.parse('2025-02-07T21:00:00-05:00')
const start = evening + 2 * hour
const midnight = start + hour
const windowAt = chargingWindow(zone)

const battery = {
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
  observedAt: evening,
  expiresAt: evening + 24 * hour,
}

const discharge = { soc: 88, battery: 3840, home: 3940, solar: 0, grid: 100 }
const charge = { soc: 62, battery: -18_600, home: 4000, solar: 0, grid: 22_600 }
const solar = { soc: 85, battery: -5000, home: 4000, solar: 9000, grid: 0 }
const idle = { soc: 88, battery: 0, home: 4000, solar: 0, grid: 4000 }

function forecast(
  now: number,
  sample: Values | ((age: number) => Values | null),
  options: { range?: RangeKey; overnight?: Overnight | null; grid?: Grid } = {},
) {
  const { range = '5m', overnight = schedule } = options
  const { windowMs } = rangeSpec(predictionRange(range))
  const history = createHistory(zone)
  const rows: Reading[] = []

  for (let age = windowMs / 1000; age >= 0; age -= 5) {
    const values = typeof sample === 'function' ? sample(age) : sample
    if (values) rows.push({ ...values, at: now - age * 1000 })
  }

  history.record(rows)
  const reading = rows.at(-1)!
  const { batteryEnergy } = history.summary(now, range)
  return predictBattery(battery, reading.soc, batteryEnergy, windowMs, {
    now,
    reading,
    grid: options.grid ?? grid,
    staleMs: 8000,
    overnight: overnight ?? undefined,
    windowAt,
    session: history.session,
  })
}

test('a changed schedule uses local minutes and wraps across midnight', () => {
  const changed = { startMinute: 1395, endMinute: 405 }
  const startsAt = start + 0.25 * hour
  const endsAt = midnight + 6.75 * hour
  expect(windowAt(start, schedule)?.active).toBe(true)
  expect(windowAt(start, changed)).toEqual({ active: false, startsAt })
  expect(windowAt(startsAt, changed)).toEqual({ active: true, startsAt, endsAt })
  expect(windowAt(endsAt, changed)).toEqual({ active: false, startsAt: startsAt + 24 * hour })
})

test.each([
  ['2025-03-09T00:00:00-05:00', 7],
  ['2025-11-02T00:00:00-04:00', 9],
])('uses elapsed hours across the DST transition on %s', (date, hours) => {
  const startsAt = Date.parse(date) - hour
  expect(windowAt(startsAt, schedule)).toEqual({
    active: true,
    startsAt,
    endsAt: startsAt + hours * hour,
  })
})

test('a local window entirely skipped in spring next opens the following day', () => {
  const now = Date.parse('2025-03-08T03:00:00-05:00')
  const next = windowAt(now, { startMinute: 130, endMinute: 150 })
  expect(next?.startsAt).toBe(Date.parse('2025-03-10T02:10:00-04:00'))
})

test.each([
  [86, 81, 'yes', 6.144],
  [92, 87, 'no', 0],
  [89, 84, 'near', 1.536],
  [21, 20, 'yes', 99.84],
])(
  'projects reserve and initial grid charge separately at %i%%',
  (soc, projectedSoc, expected, kwh) => {
    const { gridCharge } = forecast(evening, { ...discharge, soc })
    expect(gridCharge).toMatchObject({
      startsAt: start,
      projectedSoc,
      expected,
      requiredChargeKwh: expect.closeTo(kwh),
    })
    if (soc === 21) expect(gridCharge?.marginHours).toBeCloseTo(-1.6)
    else expect(gridCharge?.marginHours).toBeGreaterThan(0)
  },
)

test('net discharge with PV still projects runtime but omits the grid top-up', () => {
  const result = forecast(evening, { ...discharge, solar: 3500, home: 7440 })
  expect(result.gridCharge).toEqual({ startsAt: start, projectedSoc: 83, marginHours: 25.2 })
  expect(forecast(evening, { ...idle, solar: 3500 }).gridCharge).toBeUndefined()
})

test('a reversal stays independent of the old rate as the rolling average crosses zero', () => {
  for (const seconds of [30, 355, 370, 1200]) {
    const result = forecast(evening, (age) => (age <= seconds ? discharge : solar), {
      range: '1h',
    })
    expect(result).toMatchObject({
      averagePowerKw: 3.84,
      gridCharge: { projectedSoc: 83, expected: 'yes' },
    })
  }

  expect(forecast(evening, (age) => (age <= 20 ? discharge : idle)).state).toBe('unavailable')
  expect(forecast(evening, (age) => (age <= 60 ? solar : discharge))).toMatchObject({
    averagePowerKw: -5,
  })
})

test('long charts retain six hours of weighting while a short view follows the new load', () => {
  const load = (age: number) => (age <= 1800 ? discharge : { ...discharge, battery: 6000 })
  expect(forecast(evening, load)).toMatchObject({ averagePowerKw: 3.84 })

  const long = forecast(evening, load, { range: '6h' })
  expect(long).toMatchObject({ averagePowerKw: expect.closeTo(4.92) })
  expect(forecast(evening, load, { range: '30d' })).toEqual(long)
})

test.each([-1, 0, 1])('a sustained %i W hold replaces the preceding discharge', (watts) => {
  const steady = { ...idle, battery: watts }
  const recent = (age: number) => (age <= 60 ? steady : { ...discharge, battery: 6000 })
  expect(forecast(evening, recent)).toMatchObject({
    state: 'holding',
    gridCharge: { projectedSoc: 88, marginHours: null, expected: 'no' },
  })
})

test('holding needs stable power and SOC before projecting to the window', () => {
  const belowTarget = (age: number) => (age <= 60 ? { ...idle, soc: 82 } : solar)
  const changingSoc = (age: number) => (age < 20 ? idle : { ...idle, soc: 90 })
  expect(forecast(evening, belowTarget).gridCharge?.expected).toBe('yes')
  expect(forecast(evening, changingSoc)).toEqual({ state: 'holding' })
  expect(forecast(evening, (age) => (age % 10 ? idle : discharge)).state).toBe('unavailable')
})

test('a cycling load suppresses the wrong ETA until charging is sustained', () => {
  const noon = midnight + 12 * hour
  const watts = [-1000, -1000, -1000, 9000]
  const load = (age: number) => {
    const battery = watts[(age / 5) % watts.length]
    return { ...solar, battery, home: solar.solar + battery }
  }

  expect(forecast(noon, load)).not.toHaveProperty('hoursRemaining')
  const settled = (age: number) => (age <= 60 ? load(0) : load(age))
  expect(forecast(noon, settled)).toMatchObject({ averagePowerKw: -1, targetSoc: 100 })
})

test('measured idle samples reduce the discharge rate and change the top-up decision', () => {
  const watts = [4800, 4800, 4800, 0]
  const result = forecast(
    start - 4 * hour,
    (age) => {
      const battery = watts[(age / 5) % watts.length]
      return { ...discharge, home: battery + 100, battery, soc: 96 }
    },
    { range: '1h' },
  )
  expect(result).toMatchObject({
    averagePowerKw: expect.closeTo(3.6, 1),
    gridCharge: { projectedSoc: expect.closeTo(86.6, 1), expected: 'no' },
  })
})

test('a brief pause contributes measured power while a gap just bridges the samples', () => {
  const paused = (stop: number, row: Values | null) =>
    forecast(midnight, (age) => (age >= 10 && age <= stop ? row : charge))

  const result = paused(15, idle)
  expect(result.state).toBe('charging')
  if (result.state === 'charging') expect(result.averagePowerKw).toBeGreaterThan(-18.6)
  expect(paused(15, null)).toMatchObject({ averagePowerKw: -18.6 })
  expect(paused(20, null)).not.toHaveProperty('hoursRemaining')
  expect(paused(20, idle)).not.toHaveProperty('hoursRemaining')
})

test('charging at the overnight rate stops at the confirmed target', () => {
  const result = forecast(midnight, charge)
  expect(result).toMatchObject({
    state: 'charging',
    targetSoc: 85,
    remainingKwh: expect.closeTo(35.328),
    hoursRemaining: expect.closeTo(1.9),
    overnight: { endsAt: midnight + 7 * hour, late: false },
  })

  const stopped = { ...idle, soc: 85 }
  expect(forecast(midnight, stopped).state).toBe('reached')
  const raised = { ...schedule, targetSoc: 95 }
  const lowered = { ...schedule, targetSoc: 60 }
  expect(forecast(midnight, stopped, { overnight: raised }).state).toBe('waiting')
  expect(forecast(midnight, charge, { overnight: lowered }).state).toBe('reached')
  expect(forecast(midnight + 7 * hour, charge).state).toBe('unavailable')
})

test('a charging session starts inside the window and restarts after an outage', () => {
  expect(forecast(start + 15_000, charge).state).toBe('calculating')
  const restored = { ...grid, outages: [{ start: midnight - 60_000, end: midnight - 20_000 }] }
  expect(forecast(midnight, charge, { grid: restored }).state).toBe('calculating')

  const recovered = (age: number) =>
    age <= 40 ? { ...charge, battery: -9000, grid: 13000 } : discharge
  for (const targetSoc of [85, 95, 100]) {
    const result = forecast(midnight, recovered, { overnight: { ...schedule, targetSoc } })
    expect(result).toMatchObject({ averagePowerKw: -9, targetSoc })
  }
})

test('at dawn only a clear solar surplus warrants an ETA to full', () => {
  const dawn = midnight + 6.75 * hour
  const importing = { soc: 65, battery: -2500, solar: 3000, home: 6000, grid: 5500 }
  for (const reading of [importing, { ...importing, solar: 7000, grid: 1500 }]) {
    expect(forecast(dawn, reading)).toMatchObject({ targetSoc: 85, overnight: { late: true } })
  }
  const surplus = { ...importing, solar: 9000, grid: -500 }
  expect(forecast(dawn, surplus)).toMatchObject({ targetSoc: 100, averagePowerKw: -2.5 })
})

test('solar charging sheds the AC rate regardless of schedule availability', () => {
  const dawn = midnight + 6 * hour
  const recent = (age: number) => (age <= 40 ? solar : charge)
  for (const overnight of [
    schedule,
    { state: 'stale' },
    { state: 'uncertain' },
    { state: 'unavailable' },
  ] as const) {
    expect(forecast(dawn, recent, { overnight })).toMatchObject({
      averagePowerKw: -5,
      targetSoc: 100,
      hoursRemaining: expect.closeTo(4.61),
    })
  }
  expect(forecast(dawn, (age) => (age <= 20 ? solar : charge)).state).toBe('calculating')
})

test('only fresh, permitted settings and a live grid support AC estimates', () => {
  for (const overnight of [
    { state: 'uncertain' },
    { ...schedule, permitted: false },
    { ...schedule, expiresAt: evening },
  ] as const) {
    expect(forecast(midnight, charge, { overnight }).state).toBe('unavailable')
    expect(forecast(evening, discharge, { overnight }).gridCharge).toBeUndefined()
  }
  const down = { ...grid, state: 'down' as const, since: midnight - 60_000 }
  expect(forecast(midnight, charge, { grid: down }).state).toBe('unavailable')
  expect(forecast(midnight, discharge, { grid: down })).toMatchObject({
    state: 'discharging',
    targetSoc: 20,
  })
})

test('fresh measurements after a gap can establish a new prediction', () => {
  expect(forecast(evening, (age) => (age < 10 ? null : discharge)).state).toBe('unavailable')
  const result = forecast(evening, (age) => (age > 90 ? null : discharge))
  expect(result).toMatchObject({ averagePowerKw: 3.84, gridCharge: { projectedSoc: 83 } })
})

test('static schedules retain the rolling rate and reserve margin', () => {
  const legacy = { overnight: null }
  expect(forecast(midnight, charge, legacy)).toMatchObject({ targetSoc: 100 })
  const result = forecast(evening, discharge, legacy)
  expect(result.gridCharge).toEqual({ startsAt: start, projectedSoc: 83, marginHours: 25.2 })
  expect(forecast(evening, idle, legacy)).toEqual({ state: 'holding' })
})
