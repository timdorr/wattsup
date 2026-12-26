import { setTimeout as wait } from 'node:timers/promises'

import { expect, test, vi } from 'vitest'

import { skewMs, type Metric } from './measurements.ts'
import { telemetry } from './postgres.ts'
import { readSite } from './site.ts'

vi.mock('node:timers/promises', { spy: true })

const site = readSite('site.example.json')

function sample(time: number): Metric[] {
  return [1, 2, 3, 4].map((device_id) => ({
    time: new Date(time),
    device_id,
    register_address: 178,
    value: 100,
  }))
}

test('query failures, duplicates and historical backfill cannot advance live readings', async () => {
  const now = Date.parse('2026-01-01T01:00:00Z')
  const metrics = sample(now - 1000)

  const query = vi.fn(async (from: number, until: number) =>
    metrics.filter((row) => row.time.getTime() >= from - skewMs && row.time.getTime() < until),
  )
  const source = telemetry(site, query)

  try {
    query.mockRejectedValueOnce(new Error('database unavailable'))
    await expect(source.poll(now)).rejects.toThrow('database unavailable')

    expect(await source.poll(now)).toMatchObject([{ at: now - 1000, home: 4000 }])

    metrics.push(...sample(now - 1000))
    expect(await source.poll(now + 1000)).toEqual([])
    expect(await source.poll(now + 60_000)).toEqual([])

    // Simulate the Pi draining historical rows in the same flush as current data.
    metrics.push(...sample(now + 25_000), ...sample(now + 90_000))

    expect(await source.poll(now + 91_000)).toMatchObject([{ at: now + 90_000 }])
    await vi.waitFor(() => {
      const { history } = source.summary(now + 91_000, '3h')
      expect(history.find((bucket) => bucket.at === now + 20_000)?.home).toBe(4000)
    })

    expect(await source.poll(now + 92_000)).toEqual([])
  } finally {
    source.stop()
  }
})

test('first launch during a stall repairs queued readings from before launch', async () => {
  const now = Date.parse('2026-01-01T01:00:00Z')
  const metrics = sample(now - 120_000)
  const source = telemetry(site, async (from, until) =>
    metrics.filter((row) => row.time.getTime() >= from - skewMs && row.time.getTime() < until),
  )

  try {
    expect(await source.poll(now)).toEqual([])
    await vi.waitFor(() => {
      expect(source.summary(now).history.at(-1)?.at).toBe(now - 120_000)
    })

    metrics.push(...sample(now - 60_000), ...sample(now + 25_000))
    expect(await source.poll(now + 26_000)).toMatchObject([{ at: now + 25_000 }])

    await vi.waitFor(() => {
      const { history } = source.summary(now + 26_000)
      expect(history.find((bucket) => bucket.at === now - 60_000)?.home).toBe(4000)
    })
  } finally {
    source.stop()
  }
})

test('a blocked history page neither races live polling nor spawns work per viewer', async () => {
  const now = Date.parse('2026-01-01T01:00:00Z')
  const blocked = Promise.withResolvers<Metric[]>()
  const history = vi.fn(() => blocked.promise)
  const live = vi.fn(async (_from: number, end: number) => sample(end - 500))
  const source = telemetry(site, live, history)

  try {
    await source.poll(now)

    for (const range of ['1h', '30d', '14d', '1h', '24h'] as const) {
      expect(source.summary(now, range).historyLoading).toBe(true)
    }

    expect(await source.poll(now + 1000)).toMatchObject([{ at: now + 500, home: 4000 }])
    expect(live).toHaveBeenCalledTimes(2)
    expect(history).toHaveBeenCalledTimes(1)
  } finally {
    source.stop()
    blocked.resolve([])
  }
})

test('the shared reader prefetches the next rolling edge and cannot be triggered by viewers', async () => {
  vi.mocked(wait).mockResolvedValue(undefined)
  const width = 48 * 3_600_000
  const at = 299_500
  let last = width + at

  const battery = (ms: number) => sample(ms).map((row) => ({ ...row, register_address: 190 }))
  const points = [battery(at - 1_000), battery(at + 2_000), battery(at + 4_000)].flat()
  const live = async () => battery(last)
  const load = vi.fn(async (from: number, to: number) =>
    points.filter((row) => row.time.getTime() >= from && row.time.getTime() < to),
  )
  const configured = { ...site, battery: { ...site.battery, capacityKwh: 100 } }
  const source = telemetry(configured, live, load)

  try {
    await source.poll(last + 50)
    await vi.waitFor(() => expect(source.summary(last + 50, '2d').historyLoading).toBe(false))
    const first = source.summary(last + 50, '2d')
    expect(first.historyLoading).toBe(false)
    expect(first.batteryEnergy.coveredMs).toBe(4000)

    const calls = load.mock.calls.length
    for (let i = 0; i < 10; i++) {
      expect(source.summary(last + 50, '2d').batteryEnergy).toEqual(first.batteryEnergy)
    }
    expect(load).toHaveBeenCalledTimes(calls)

    last += 1_000
    await source.poll(last + 50)
    const next = source.summary(last + 50, '2d')
    expect(next.historyLoading).toBe(false)
    // The moving start loses one second, while the live edge gains it.
    expect(next.batteryEnergy.coveredMs).toBe(4000)
  } finally {
    source.stop()
    vi.mocked(wait).mockRestore()
  }
})
