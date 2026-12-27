import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, onTestFinished, test, vi } from 'vitest'

import type { Reading, Update } from '../model.ts'
import { fixture } from '../tests/fixtures.ts'

const initial = fixture()
const reading = initial.reading!
const poll = vi.fn<() => Promise<Reading[]>>()

async function setup(loading = false, chartLoading = loading) {
  vi.useFakeTimers({ now: reading.at })
  const stateDirectory = mkdtempSync(join(tmpdir(), 'sampler-'))
  vi.stubEnv('STATE_DIRECTORY', stateDirectory)
  vi.stubEnv('SITE_FILE', 'site.example.json')
  vi.stubEnv('DATABASE_URL', 'unused')
  vi.stubEnv('DELIVERY', 'dry-run')

  const source = {
    poll,
    observation: () => null,
    summary: (_now: number, range: string = '1h') => ({
      recentPower: {},
      dailyPower: [],
      batteryEnergy:
        range === '1h'
          ? { weightedPowerW: 6000, wattHours: 6000, coveredMs: 3600000 }
          : { weightedPowerW: 6000, wattHours: 36_000, coveredMs: 21_600_000 },
      historyLoading: chartLoading,
      predictionLoading: loading,
      history: initial.history.slice(-2),
      today: initial.today,
    }),
    close: async () => {},
  }

  vi.doMock('./postgres', () => ({ createSource: () => source }))
  const sampler = await import('./telemetry.server')

  onTestFinished(async () => {
    await sampler.stop()
    rmSync(stateDirectory, { recursive: true })
  })

  return sampler
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
  vi.useRealTimers()
  vi.restoreAllMocks()
  poll.mockReset()
})

test('missing site configuration prevents the first poll', async () => {
  vi.stubEnv('SITE_FILE', undefined)
  await expect(import('./telemetry.server')).rejects.toThrow('Missing SITE_FILE')
  expect(poll).not.toHaveBeenCalled()
})

test('zero viewers, a blocked query, failures, old results and sustained recovery', async () => {
  const pending = Promise.withResolvers<Reading[]>()
  poll.mockResolvedValueOnce([reading]).mockReturnValueOnce(pending.promise)
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const sampler = await setup()

  await vi.advanceTimersByTimeAsync(9000)
  const delayed = sampler.current()
  expect(delayed.now - delayed.reading!.at).toBeGreaterThan(delayed.staleMs)
  expect(sampler.snapshot().grid.unavailableSince).toBeNull()
  expect(poll).toHaveBeenCalledTimes(2)

  poll.mockRejectedValue(new Error('Disconnected'))
  pending.resolve([])
  await vi.advanceTimersByTimeAsync(21000)

  expect(warn).toHaveBeenCalledExactlyOnceWith('Telemetry query failed')
  expect(sampler.snapshot().grid.unavailableSince).toBe(reading.at)

  poll.mockResolvedValue([{ ...reading, at: reading.at - 1 }, reading])
  await vi.advanceTimersByTimeAsync(11000)
  expect(sampler.snapshot().reading).toEqual(reading)
  expect(sampler.snapshot().grid.unavailableSince).toBe(reading.at)

  poll.mockImplementation(async () => [{ ...reading, at: Date.now() }])
  await vi.advanceTimersByTimeAsync(11000)
  expect(sampler.snapshot().grid.unavailableSince).toBeNull()
  expect(info).toHaveBeenCalledTimes(3)
})

test('small startup exports appear online immediately', async () => {
  poll.mockResolvedValue([{ ...reading, grid: -10 }])
  const sampler = await setup()

  await vi.advanceTimersByTimeAsync(0)
  expect(sampler.snapshot().grid.state).toBe('up')
  expect(sampler.current().reading?.grid).toBe(-10)
})

test('only sustained measured zeroes change the shared grid state', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  let grid = 10
  poll.mockImplementation(async () => [
    { ...reading, at: Date.now(), gridAt: Date.now(), grid },
  ])
  const sampler = await setup()

  await vi.advanceTimersByTimeAsync(0)
  grid = 0
  await vi.advanceTimersByTimeAsync(10_000)
  expect(sampler.current()).toMatchObject({ grid: { state: 'up' }, reading: { grid: 0 } })
  expect(info).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(1000)
  const down = sampler.snapshot()
  expect(down.grid.state).toBe('down')
  expect(down.grid.since).toBe(reading.at + 1000)
  expect(info).toHaveBeenCalledOnce()

  grid = -10
  await vi.advanceTimersByTimeAsync(11_000)
  expect(sampler.current()).toMatchObject({
    reading: { grid: -10 },
    grid: { state: 'up', since: null },
  })
  expect(info).toHaveBeenCalledTimes(2)
})

test('a held zero display during partial sweeps cannot confirm an outage', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  poll.mockImplementation(async () => {
    const at = Date.now()
    if (at < reading.at + 7000) return [{ ...reading, at, gridAt: at, grid: 0 }]
    return [
      { ...reading, at, solar: null, home: null, battery: null, grid: null, gridAt: null },
    ]
  })
  const sampler = await setup()

  await vi.advanceTimersByTimeAsync(12_000)
  expect(sampler.snapshot().reading?.grid).toBe(0)
  expect(sampler.snapshot().grid.since).toBeNull()
  await vi.advanceTimersByTimeAsync(6000)
  expect(sampler.snapshot().grid.state).toBe('unknown')
  expect(info).not.toHaveBeenCalled()
})

test('concurrent streams share the sampler and reconnect with complete history', async () => {
  poll.mockResolvedValue([reading])
  const sampler = await setup()
  const { subscribe } = await import('./events')

  function viewer() {
    const connection = new AbortController()
    const reader = subscribe(connection.signal, sampler.snapshot())!.getReader()

    return {
      close: () => connection.abort(),
      async next(): Promise<Update | null> {
        const { done, value } = await reader.read()
        if (done) return null
        return JSON.parse(new TextDecoder().decode(value).slice(6))
      },
    }
  }

  await vi.advanceTimersByTimeAsync(0)
  const first = viewer()
  const slow = viewer()
  expect((await first.next())?.history).toHaveLength(2)

  for (let i = 1; i <= 5; i++) {
    await vi.advanceTimersByTimeAsync(1000)
    const event = await first.next()
    expect(event?.now).toBe(reading.at + i * 1000)
    if (i > 1) expect(event?.history).toEqual([])
  }
  expect(poll).toHaveBeenCalledTimes(6)

  first.close()
  expect(await first.next()).toBeNull()
  for (let i = 0; i < 3; i++) await slow.next()
  expect(await slow.next()).toBeNull()

  const resumed = viewer()
  const snapshot = await resumed.next()
  expect(snapshot?.reset).toBe(true)
  expect(snapshot?.history).toHaveLength(2)
  resumed.close()
})

test('brief skew holds a complete frame without extending its freshness', async () => {
  poll.mockResolvedValueOnce([reading]).mockImplementation(async () => [
    {
      ...reading,
      at: Date.now(),
      solar: null,
      home: null,
      battery: null,
      grid: null,
      soc: 80,
    },
  ])
  const sampler = await setup()

  await vi.advanceTimersByTimeAsync(6000)
  expect(sampler.snapshot().reading).toMatchObject({
    at: reading.at,
    battery: reading.battery,
    soc: 80,
  })
  expect(sampler.snapshot().prediction).toMatchObject({
    state: 'discharging',
    hoursRemaining: 15.36,
  })

  await vi.advanceTimersByTimeAsync(3000)
  expect(sampler.current().reading).toMatchObject({ solar: null, home: null, soc: 80 })
})

test('a fresh power reading cannot refresh stale SOC or override the historical direction', async () => {
  poll
    .mockResolvedValueOnce([reading])
    .mockImplementation(async () => [{ ...reading, at: Date.now(), socAt: reading.at }])
  const sampler = await setup()
  await vi.advanceTimersByTimeAsync(1000)
  expect(sampler.snapshot().reading?.battery).toBeLessThan(0)
  expect(sampler.snapshot().prediction).toMatchObject({
    state: 'discharging',
    averagePowerKw: 6,
  })

  await vi.advanceTimersByTimeAsync(8000)
  expect(sampler.snapshot().prediction?.state).toBe('unavailable')
})

test('even sufficient coverage cannot show a projection during a history repair', async () => {
  poll.mockResolvedValue([reading])
  const sampler = await setup(true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(sampler.snapshot().prediction?.state).toBe('unavailable')
})

test('a long chart can load while the six-hour estimate tracks the live direction', async () => {
  poll.mockImplementation(async () => [{ ...reading, at: Date.now(), battery: 3000 }])
  const sampler = await setup(false, true)
  await vi.advanceTimersByTimeAsync(1000)
  const long = sampler.snapshot('30d')
  expect(long.historyLoading).toBe(true)
  expect(long.prediction).toMatchObject({
    state: 'discharging',
    averagePowerKw: 6,
    gridCharge: { marginHours: expect.any(Number) },
  })
  expect(long.prediction).toEqual(sampler.snapshot('6h').prediction)

  poll.mockImplementation(async () => [{ ...reading, at: Date.now(), battery: -3000 }])
  await vi.advanceTimersByTimeAsync(1000)
  const charging = sampler.snapshot('30d').prediction
  expect(charging?.state).toBe('discharging')
  expect(charging).not.toHaveProperty('gridCharge')
})
