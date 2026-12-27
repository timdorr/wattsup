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

function sample(at: number, devices = tou.devices, target = 85, flags = 1) {
  const values = [2315, 700, target, flags]
  return devices.flatMap((device_id) =>
    [255, 250, 273, 279].map((register_address, i) => ({
      device_id,
      register_address,
      value: values[i],
      time: new Date(at - 3 + i),
    })),
  )
}

test('settings cannot overlap telemetry or refresh its timestamps', () => {
  const meter = { wattsPerUnit: 1, meters: [[1]] }
  const gridCharging = { startHour: 23, endHour: 7, tou }
  const profile = {
    timeZone: 'UTC',
    solar: { wattsPerUnit: 1, inputs: [{ device: 1, registers: [186] }] },
    home: { ...meter, register: 178 },
    grid: { ...meter, register: 169 },
    battery: { ...meter, register: 190, gridCharging },
    soc: { register: 184, banks: [{ devices: [1] }] },
  }
  expect(() => parseSite({ ...profile, home: { ...meter, register: 273 } })).toThrow()

  const site = parseSite(profile)
  const rows = sample(2000)
  const power = { ...rows[0], time: new Date(0), register_address: 190, value: 100 }
  expect(readings(site, rows, 0)).toEqual([])
  expect(readings(site, [power, ...rows], 0)).toEqual(readings(site, [power], 0))
})

test('the designated inverter updates immediately and ages independently', () => {
  const settings = createOvernight({ ...tou, devices: [3] })
  settings.observe(sample(100), 100)
  expect(settings.current(100)).toMatchObject({
    state: 'ready',
    startMinute: 1395,
    endMinute: 420,
    targetSoc: 85,
    permitted: true,
    observedAt: 97,
  })

  settings.observe(sample(200, [3], 95, 2), 200)
  settings.observe([...sample(150), ...sample(400)], 300)
  expect(settings.current(300)).toMatchObject({ targetSoc: 95, permitted: false })

  settings.observe(sample(180_200, [1, 2, 4]), 180_200)
  expect(settings.current(180_200).state).toBe('stale')
})

test.each([
  [0, 2360],
  [0, 700],
  [2, 101],
  [3, 65536],
])('rejects schedule word %i with value %i', (index, value) => {
  const settings = createOvernight({ ...tou, devices: [1] })
  const rows = sample(100, [1])
  rows[index].value = value
  settings.observe(rows, 100)
  expect(settings.current(100).state).toBe('unavailable')
})

test('parallel devices must agree and independently confirm a change', () => {
  const settings = createOvernight(tou)
  settings.observe(sample(10, [2, 3]), 10)
  expect(settings.current(10).state).toBe('unavailable')

  // Different flag words still agree when the Charge bit matches.
  settings.observe(sample(20, [4], 85, 0xffff), 20)
  expect(settings.current(20)).toMatchObject({ state: 'ready', observedAt: 7 })

  // Even a single fresh target from a partially available device can veto agreement.
  settings.observe([sample(30, [1], 95)[2]], 30)
  expect(settings.current(30).state).toBe('uncertain')

  const changed = sample(40, tou.devices, 95)
  settings.observe(changed, 40)
  settings.observe([...changed, ...sample(50, [1, 2], 95)], 50)
  expect(settings.current(50).state).toBe('uncertain')

  settings.observe(sample(60, [3], 95), 60)
  expect(settings.current(60)).toMatchObject({ state: 'ready', targetSoc: 95, observedAt: 47 })
})

test('a failed lookup leaves the last observation to expire until recovery', async () => {
  vi.useFakeTimers()
  for (const level of ['warn', 'info'] as const) {
    const log = console[level]
    vi.spyOn(console, level).mockImplementation((...args) => {
      if (!['TOU query failed', 'TOU query recovered'].includes(args[0])) log(...args)
    })
  }

  const load = vi.fn(async (now: number) => sample(now))
  const watcher = watchOvernight({ ...tou, maxAgeSeconds: 20 }, load)

  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(watcher.current(Date.now()).state).toBe('ready')

    const timeout = new Error('timeout')
    load.mockRejectedValueOnce(timeout).mockRejectedValueOnce(timeout)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(watcher.current(Date.now()).state).toBe('ready')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(watcher.current(Date.now()).state).toBe('stale')

    await vi.advanceTimersByTimeAsync(10_000)
    expect(watcher.current(Date.now()).state).toBe('ready')
  } finally {
    watcher.close()
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
