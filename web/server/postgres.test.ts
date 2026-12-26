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

test('a partial latest sweep still supplies the last complete total to all dashboard ranges', async () => {
  const now = Date.parse('2026-01-01T01:00:00Z')
  const meters = sample(now - 3500)
  const grid = sample(now - 500).map((row) => ({ ...row, register_address: 169, value: 0 }))
  const query = vi.fn(async () => [...meters, ...grid])
  const source = telemetry(site, query, async () => [])

  try {
    const [latest] = await source.poll(now)
    expect(latest).toMatchObject({ home: null, grid: 0 })

    const power = {
      home: { at: now - 3500, watts: 4000 },
      grid: { at: now - 500, watts: 0 },
    }

    expect(source.summary(now, '1h').recentPower).toEqual(power)
    expect(source.summary(now, '30d').recentPower).toEqual(power)
    expect(query).toHaveBeenCalledTimes(1)
  } finally {
    source.stop()
  }
})

test('a flush retains intervening nonzero grid samples but ignores repeated rows', async () => {
  const now = Date.parse('2026-01-01T01:00:00Z')
  function grid(second: number, raw: number) {
    return sample(now + second * 1000).map((row) => ({
      ...row,
      register_address: 169,
      value: raw,
    }))
  }

  const rows = [...grid(-2, 0), ...grid(-1, 0)]
  const source = telemetry(
    site,
    async () => rows,
    async () => [],
  )

  try {
    // No startup replay. Later polls must see the nonzero frame in the middle.
    expect(await source.poll(now)).toHaveLength(1)

    rows.push(...grid(0, 0), ...grid(1, -1), ...grid(2, 0))
    const batch = await source.poll(now + 2500)
    expect(batch.map((row) => row.grid)).toEqual([0, -40, 0])
    expect(await source.poll(now + 3000)).toEqual([])
  } finally {
    source.stop()
  }
})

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

    // The live query returned no frame, but the display has the last total
    // with its real age, independent of the viewer's range.
    expect(source.summary(now, '7d').recentPower.home).toEqual({
      at: now - 120_000,
      watts: 4000,
    })
    expect(await source.poll(now + 1000)).toEqual([])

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

test('long chart loading and a five-minute rollover need no extra prediction queries', async () => {
  vi.mocked(wait).mockResolvedValue(undefined)
  const hour = 3_600_000
  let last = 48 * hour + 299_500
  const cutoff = last - 6 * hour
  const blocked = Promise.withResolvers<Metric[]>()

  const battery = (ms: number) => sample(ms).map((row) => ({ ...row, register_address: 190 }))
  const live = async () => battery(last)
  const load = vi.fn(async (from: number, to: number) => {
    if (to <= cutoff) return blocked.promise
    return from <= cutoff ? battery(cutoff + 1000) : []
  })
  const source = telemetry(site, live, load)

  try {
    await source.poll(last + 50)
    await vi.waitFor(() =>
      expect(source.summary(last + 50, '30d').predictionLoading).toBe(false),
    )
    expect(source.summary(last + 50, '30d').historyLoading).toBe(true)

    blocked.resolve([])
    await vi.waitFor(() => expect(source.summary(last + 50, '30d').historyLoading).toBe(false))
    const calls = load.mock.calls.length
    expect(load.mock.calls.every(([from, to]) => to - from <= 600_000)).toBe(true)

    last += 1_000
    await source.poll(last + 50)
    for (const range of ['2d', '7d', '14d', '30d'] as const) {
      expect(source.summary(last + 50, range).batteryEnergy.coveredMs).toBe(1000)
    }
    expect(load).toHaveBeenCalledTimes(calls)
  } finally {
    source.stop()
    blocked.resolve([])
    vi.mocked(wait).mockRestore()
  }
})
