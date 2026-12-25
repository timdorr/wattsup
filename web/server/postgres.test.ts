import { expect, test, vi } from 'vitest'

import { skewMs, type Metric } from './measurements.ts'
import { telemetry } from './postgres.ts'
import { readSite } from './site.ts'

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
      const { history } = source.summary(now + 91_000)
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
    expect(source.summary(now).history.at(-1)?.at).toBe(now - 120_000)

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
