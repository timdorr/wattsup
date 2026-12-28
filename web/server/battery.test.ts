import { expect, test } from 'vitest'

import { predictionRange, ranges, type RangeKey } from '../app/ranges'

import { batteryMode, predictBattery } from './battery'
import type { Frame, Latest, Outage, Schedule } from './db'

type Values = Omit<Frame, 'at'>
type Load = (age: number) => Values | null

const hour = 3_600_000
const evening = Date.parse('2025-02-07T21:00:00-05:00')
const start = evening + 2 * hour
const midnight = start + hour

const schedule = {
  state: 'ready' as const,
  observedAt: evening,
  targetSoc: 85,
  permitted: true,
  startsAt: start,
  endsAt: start + 8 * hour,
}

const discharge = { soc: 88, battery: 3840, home: 3940, solar: 0, grid: 100 }
const charge = { soc: 62, battery: -18_600, home: 4000, solar: 0, grid: 22_600 }
const solar = { soc: 85, battery: -5000, home: 4000, solar: 9000, grid: 0 }
const idle = { soc: 88, battery: 0, home: 4000, solar: 0, grid: 4000 }

function forecast(
  now: number,
  sample: Values | Load,
  options: {
    range?: RangeKey
    schedule?: Schedule
    outage?: Outage
    live?: Latest['battery']
  } = {},
) {
  const { windowMs } = ranges[predictionRange(options.range ?? '5m')]
  const frames: Frame[] = []

  for (let age = windowMs / 1000; age >= 0; age -= 5) {
    const values = typeof sample === 'function' ? sample(age) : sample
    if (values) frames.push({ ...values, at: now - age * 1000 })
  }

  const live = { value: frames.at(-1)!.battery, at: now }
  return predictBattery(frames, { now, live, windowMs, outage: null, schedule, ...options })
}

test.each([
  [6000, 9000, -2800, 'unknown'],
  [4000, 6100, 300, 'solar'],
  [15000, 16750, 750, 'mixed'],
  [6000, 3000, 5500, 'ac'],
])('accounts for load %s W, solar %s W and grid %s W', (home, solar, grid, mode) => {
  expect(batteryMode({ battery: -2500, home, solar, grid })).toBe(mode)
})

test('power within the deadband is idle', () => {
  for (const battery of [-100, -1, 0, 1, 100]) {
    expect(batteryMode({ ...idle, battery })).toBe('idle')
  }
  expect(batteryMode({ ...idle, battery: 101 })).toBe('discharge')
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
  const tomorrow = { ...schedule, startsAt: start + 24 * hour, endsAt: start + 32 * hour }
  const watts = [-1000, -1000, -1000, 9000]
  const load = (age: number) => {
    const battery = watts[(age / 5) % watts.length]
    return { ...solar, battery, home: solar.solar + battery }
  }

  expect(forecast(noon, load, { schedule: tomorrow })).not.toHaveProperty('hoursRemaining')
  const settled = (age: number) => (age <= 60 ? load(0) : load(age))
  expect(forecast(noon, settled, { schedule: tomorrow })).toMatchObject({
    averagePowerKw: -1,
    targetSoc: 100,
  })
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
  expect(paused(25, null)).not.toHaveProperty('hoursRemaining')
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
  expect(forecast(midnight, stopped, { schedule: raised }).state).toBe('waiting')
  expect(forecast(midnight, charge, { schedule: lowered }).state).toBe('reached')
  const next = { ...schedule, startsAt: start + 24 * hour, endsAt: start + 32 * hour }
  expect(forecast(midnight + 7 * hour, charge, { schedule: next }).state).toBe('unavailable')
})

test('a charging session starts inside the window and restarts after an outage', () => {
  expect(forecast(start + 15_000, charge).state).toBe('calculating')
  const restored = midnight - 20_000
  const outage = { start: midnight - 60_000, lastDown: restored, end: restored }
  expect(forecast(midnight, charge, { outage }).state).toBe('calculating')

  const recovered = (age: number) =>
    age <= 40 ? { ...charge, battery: -9000, grid: 13000 } : discharge
  for (const targetSoc of [85, 95, 100]) {
    const result = forecast(midnight, recovered, { schedule: { ...schedule, targetSoc } })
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
  for (const settings of [schedule, { state: 'stale' }, { state: 'unavailable' }] as const) {
    expect(forecast(dawn, recent, { schedule: settings })).toMatchObject({
      averagePowerKw: -5,
      targetSoc: 100,
      hoursRemaining: expect.closeTo(4.61),
    })
  }
  expect(forecast(dawn, (age) => (age <= 20 ? solar : charge)).state).toBe('calculating')
})

test('only fresh, permitted settings and a live grid support AC estimates', () => {
  for (const settings of [{ state: 'stale' }, { ...schedule, permitted: false }] as const) {
    expect(forecast(midnight, charge, { schedule: settings }).state).toBe('unavailable')
    expect(forecast(evening, discharge, { schedule: settings }).gridCharge).toBeUndefined()
  }
  const outage = { start: midnight - 60_000, lastDown: midnight, end: null }
  expect(forecast(midnight, charge, { outage }).state).toBe('unavailable')
  expect(forecast(midnight, discharge, { outage })).toMatchObject({
    state: 'discharging',
    targetSoc: 20,
  })
})

test.each([
  [3840, 200, 'discharging'],
  [3840, 0, 'unavailable'],
  [3840, -16_000, 'unavailable'],
  [120, 90, 'discharging'],
  [0, 90, 'holding'],
  [90, 120, 'holding'],
  [0, 3840, 'unavailable'],
])(
  'after averaging %i W, a live reading of %i W makes the estimate %s',
  (battery, value, state) => {
    const live = { value, at: evening }
    expect(forecast(evening, { ...discharge, battery }, { live }).state).toBe(state)
  },
)

test('an estimate lasts through a short gap and starts again after a long one', () => {
  expect(forecast(evening, (age) => (age < 15 ? null : discharge)).state).toBe('discharging')
  expect(forecast(evening, (age) => (age < 20 ? null : discharge)).state).toBe('unavailable')
  const result = forecast(evening, (age) => (age > 90 ? null : discharge))
  expect(result).toMatchObject({ averagePowerKw: 3.84, gridCharge: { projectedSoc: 83 } })
})

test.each([2, 3])('%i missing frames inside a session barely move the estimate', (missing) => {
  const load = (age: number) => ({ ...discharge, battery: 3840 + 400 * Math.sin(age / 40) })
  const partial = (age: number) => (age >= 60 && age < 60 + missing * 5 ? null : load(age))
  const [whole, estimate] = [load, partial].map((sample) => forecast(evening, sample))

  expect(estimate).not.toEqual(whole)
  expect(estimate).toMatchObject({ state: 'discharging', hoursRemaining: expect.any(Number) })
  if (estimate.state !== 'discharging' || whole.state !== 'discharging') return
  expect(estimate.hoursRemaining / whole.hoursRemaining).toBeCloseTo(1, 2)
})
