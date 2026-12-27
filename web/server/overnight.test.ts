import { expect, test, vi } from 'vitest'

import { readings } from './measurements'
import { createOvernight, watchOvernight } from './overnight'
import { parseSite } from './site'

const tou = {
  devices: [1, 2, 3, 4],
  startRegister: 255,
  endRegister: 250,
  targetSocRegister: 273,
  flagsRegister: 279,
  chargeMask: 1,
  maxAgeSeconds: 180,
}

const site = {
  timeZone: 'UTC',
  solar: { wattsPerUnit: 1, inputs: [{ device: 1, registers: [186] }] },
  home: { register: 178, wattsPerUnit: 1, meters: [[1]] },
  grid: { register: 169, wattsPerUnit: 1, meters: [[1]] },
  battery: { register: 190, wattsPerUnit: 1, meters: [[1]] },
  soc: { register: 184, banks: [{ devices: [1] }] },
}

function configure(mapping: unknown) {
  const gridCharging = { startHour: 23, endHour: 7, tou: mapping }
  return parseSite({ ...site, battery: { ...site.battery, gridCharging } })
}

function sample(at: number, devices = tou.devices, target = 85, flags = 1) {
  return devices.flatMap((device_id) =>
    [
      [255, 2315],
      [250, 700],
      [273, target],
      [279, flags],
    ].map(([register_address, value], i) => ({
      device_id,
      register_address,
      time: new Date(at - 3 + i),
      value,
    })),
  )
}

test('validates optional site mappings separately from ordinary measurement inputs', () => {
  expect(parseSite(site).battery.gridCharging).toBeUndefined()
  expect(configure(undefined).battery.gridCharging?.tou).toBeUndefined()
  expect(configure(tou).battery.gridCharging?.tou).toEqual(tou)

  for (const change of [
    { devices: [] },
    { devices: [1, 1] },
    { maxAgeSeconds: 0 },
    { targetSocRegister: 190 },
    { flagsRegister: 250 },
    { chargeMask: 65536 },
    { chargeMask: 0 },
    { startRegister: -1 },
    { extra: true },
  ]) {
    expect(() => configure({ ...tou, ...change })).toThrow()
  }
})

test.each([
  [0, false],
  [2, false],
  [0x8001, true],
  [0xffff, true],
])('decodes HHMM and isolates Charge in word %i', (flags, permitted) => {
  const settings = createOvernight(tou)
  settings.observe(sample(100, tou.devices, 85, flags), 100)
  expect(settings.current(100)).toEqual({
    state: 'ready',
    startMinute: 1395,
    endMinute: 420,
    targetSoc: 85,
    permitted,
    observedAt: 97,
    expiresAt: 180097,
  })
  expect(settings.current(180097)).toEqual({ state: 'stale' })
})

test('a single configured inverter is authoritative on each fresh valid readback', () => {
  const settings = createOvernight({ ...tou, devices: [3] })
  settings.observe(sample(100), 100)
  expect(settings.current(100)).toMatchObject({ state: 'ready', targetSoc: 85 })

  settings.observe([sample(200, [3], 95)[2], ...sample(200, [1, 2, 4])], 200)
  expect(settings.current(200)).toMatchObject({ state: 'ready', targetSoc: 95 })
  settings.observe(sample(150, [3]), 300)
  expect(settings.current(300)).toMatchObject({ state: 'ready', targetSoc: 95 })

  settings.observe(sample(400, [3], 101), 400)
  expect(settings.current(400).state).toBe('unavailable')
  settings.observe(sample(500, [3], 90, 2), 500)
  expect(settings.current(500)).toMatchObject({
    state: 'ready',
    targetSoc: 90,
    permitted: false,
  })

  settings.observe(sample(180500, [1, 2, 4]), 180500)
  expect(settings.current(180500).state).toBe('stale')
})

test('a complete majority may omit any inverter, but a partial dissent still matters', () => {
  const settings = createOvernight(tou)
  settings.observe(sample(10, [2, 3]), 10)
  expect(settings.current(10).state).toBe('unavailable')
  settings.observe(sample(20, [4]), 20)
  expect(settings.current(20)).toMatchObject({ state: 'ready', observedAt: 7 })

  settings.observe([sample(30, [1], 75)[2]], 30)
  expect(settings.current(30).state).toBe('uncertain')
  settings.observe(sample(40, [1]), 40)
  expect(settings.current(40)).toMatchObject({ state: 'ready', observedAt: 7 })

  settings.observe([], 180007)
  expect(settings.current(180007).state).toBe('stale')
})

test('a changed target needs independent readback and survives delayed backfill', () => {
  const settings = createOvernight(tou)
  settings.observe(sample(100), 100)
  settings.observe(sample(200, [1, 2, 3], 95), 200)
  expect(settings.current(200).state).toBe('uncertain')

  const changed = sample(300, [4], 95)
  settings.observe(changed, 300)
  settings.observe(changed, 400)
  expect(settings.current(400).state).toBe('uncertain')
  settings.observe(sample(500, [1, 2], 95), 500)
  expect(settings.current(500).state).toBe('uncertain')
  settings.observe(sample(600, [3], 95), 600)
  expect(settings.current(600)).toMatchObject({ state: 'ready', targetSoc: 95 })

  settings.observe([...sample(123), ...sample(1000)], 700)
  expect(settings.current(700)).toMatchObject({
    state: 'ready',
    targetSoc: 95,
    observedAt: 497,
  })
})

test('a flag change requires confirmation, unrelated bits do not', () => {
  const settings = createOvernight(tou)
  settings.observe([...sample(10, [1, 2, 3]), ...sample(10, [4], 85, 3)], 10)
  expect(settings.current(10)).toMatchObject({ state: 'ready', permitted: true })

  settings.observe(sample(20, tou.devices, 85, 2), 20)
  expect(settings.current(20).state).toBe('uncertain')
  settings.observe(sample(30, tou.devices, 85, 2), 30)
  expect(settings.current(30)).toMatchObject({
    state: 'ready',
    permitted: false,
    targetSoc: 85,
  })
})

test.each([
  [0, 2360],
  [1, 2400],
  [0, 700],
  [2, 101],
  [2, -1],
  [3, 65536],
  [3, 0.1],
])('rejects malformed schedule word %i with value %i', (index, value) => {
  const settings = createOvernight(tou)
  const rows = sample(100)
  rows[index].value = value
  settings.observe(rows, 100)
  expect(settings.current(100).state).not.toBe('ready')
})

test('configuration cannot create, refresh or extend a telemetry frame', () => {
  const profile = configure(tou)
  const rows = sample(2000)
  const power = { ...rows[0], time: new Date(0), register_address: 190, value: 100 }
  expect(readings(profile, rows, 0)).toEqual([])
  expect(readings(profile, [power, ...rows], 0)).toEqual(readings(profile, [power], 0))
  expect(readings(profile, [power, ...rows], 1)).toEqual([])
})

test('one viewer-independent query loop ages on failure, recovers and stops', async () => {
  vi.useFakeTimers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const load = vi.fn(async (now: number) => sample(now))
  const watcher = watchOvernight({ ...tou, maxAgeSeconds: 20 }, load)

  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(watcher.current(Date.now()).state).toBe('ready')
    expect(watcher.current(Date.now()).state).toBe('ready')
    expect(load).toHaveBeenCalledTimes(1)

    load.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('timeout'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(watcher.current(Date.now()).state).toBe('ready')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(watcher.current(Date.now()).state).toBe('stale')
    expect(warn).toHaveBeenCalledExactlyOnceWith('TOU query failed')

    await vi.advanceTimersByTimeAsync(10_000)
    expect(watcher.current(Date.now()).state).toBe('ready')
    expect(info).toHaveBeenCalledExactlyOnceWith('TOU query recovered')
    watcher.close()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(load).toHaveBeenCalledTimes(4)
  } finally {
    watcher.close()
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
