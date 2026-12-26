import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, test, vi } from 'vitest'

import type { Reading, Update } from '../model.ts'
import { fixture } from '../tests/fixtures.ts'
import { createMonitor } from './incidents.ts'
import { startSampler } from './sampler.ts'
import { readSite } from './site.ts'
import { status } from './status.ts'

const initial = fixture()
const reading = initial.reading!
const poll = vi.fn<() => Promise<Reading[]>>()

function setup(loading = false, chartLoading = loading) {
  vi.useFakeTimers({ now: reading.at })
  const stateDirectory = mkdtempSync(join(tmpdir(), 'sampler-'))
  const settings = { site: 'Test', timeZone: 'UTC', staleMs: 8000, stateDirectory }
  const site = readSite('site.example.json')
  const monitor = createMonitor(settings)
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

  site.battery.capacityKwh = 153.6
  const sampler = startSampler(source, monitor, site, settings.staleMs)
  return { sampler, stateDirectory }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  poll.mockReset()
})

test('zero viewers, a blocked query, failures, old results and sustained recovery', async () => {
  const pending = Promise.withResolvers<Reading[]>()
  poll.mockResolvedValueOnce([reading]).mockReturnValueOnce(pending.promise)
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { sampler, stateDirectory } = setup()

  try {
    await vi.advanceTimersByTimeAsync(9000)
    expect(status(sampler.snapshot())?.status).toBe('stale')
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
  } finally {
    await sampler.close()
    rmSync(stateDirectory, { recursive: true })
  }
})

test('small startup exports appear online immediately for API and dashboard', async () => {
  poll.mockResolvedValue([{ ...reading, grid: -10 }])
  const { sampler, stateDirectory } = setup()

  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(sampler.snapshot().grid.state).toBe('up')
    expect(status(sampler.snapshot())).toMatchObject({
      grid_state: 'up',
      grid_direction: 'exporting',
      grid_w: 10,
    })
  } finally {
    await sampler.close()
    rmSync(stateDirectory, { recursive: true })
  }
})

test('only sustained measured zeroes change the dashboard and API together', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  let grid = 10
  poll.mockImplementation(async () => [
    { ...reading, at: Date.now(), gridAt: Date.now(), grid },
  ])
  const { sampler, stateDirectory } = setup()

  try {
    await vi.advanceTimersByTimeAsync(0)
    grid = 0
    await vi.advanceTimersByTimeAsync(10_000)
    expect(status(sampler.snapshot())).toMatchObject({ grid_state: 'up', grid_w: 0 })
    expect(info).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1000)
    const down = sampler.snapshot()
    expect(down.grid.state).toBe('down')
    expect(status(down)).toMatchObject({
      grid_state: 'down',
      grid_w: null,
      grid_outage_since: new Date(reading.at + 1000).toISOString(),
    })
    expect(info).toHaveBeenCalledOnce()

    grid = -10
    await vi.advanceTimersByTimeAsync(11_000)
    expect(status(sampler.snapshot())).toMatchObject({
      grid_state: 'up',
      grid_w: 10,
      grid_direction: 'exporting',
      grid_outage_since: null,
    })
    expect(info).toHaveBeenCalledTimes(2)
  } finally {
    await sampler.close()
    rmSync(stateDirectory, { recursive: true })
  }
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
  const { sampler, stateDirectory } = setup()

  try {
    await vi.advanceTimersByTimeAsync(12_000)
    expect(sampler.snapshot().reading?.grid).toBe(0)
    expect(sampler.snapshot().grid.since).toBeNull()
    await vi.advanceTimersByTimeAsync(6000)
    expect(sampler.snapshot().grid.state).toBe('unknown')
    expect(info).not.toHaveBeenCalled()
  } finally {
    await sampler.close()
    rmSync(stateDirectory, { recursive: true })
  }
})

test('concurrent streams share the sampler and reconnect with complete history', async () => {
  poll.mockResolvedValue([reading])
  const { sampler, stateDirectory } = setup()

  function viewer() {
    const connection = new AbortController()
    const reader = sampler.events(connection.signal).body!.getReader()

    return {
      close: () => connection.abort(),
      async next(): Promise<Update | null> {
        const { done, value } = await reader.read()
        if (done) return null
        return JSON.parse(new TextDecoder().decode(value).slice(6))
      },
    }
  }

  try {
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
  } finally {
    await sampler.close()
    rmSync(stateDirectory, { recursive: true })
  }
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
  const { sampler, stateDirectory } = setup()

  try {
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
    expect(status(sampler.snapshot())).toMatchObject({
      status: 'partial',
      solar_w: null,
      home_w: null,
      battery_soc_pct: 80,
    })
  } finally {
    await sampler.close()
    rmSync(stateDirectory, { recursive: true })
  }
})

test('a fresh power reading cannot refresh stale SOC or override the historical direction', async () => {
  poll
    .mockResolvedValueOnce([reading])
    .mockImplementation(async () => [{ ...reading, at: Date.now(), socAt: reading.at }])
  const { sampler, stateDirectory } = setup()
  try {
    await vi.advanceTimersByTimeAsync(1000)
    expect(sampler.snapshot().reading?.battery).toBeLessThan(0)
    expect(sampler.snapshot().prediction).toMatchObject({
      state: 'discharging',
      averagePowerKw: 6,
    })

    await vi.advanceTimersByTimeAsync(8000)
    expect(sampler.snapshot().prediction?.state).toBe('unavailable')
  } finally {
    await sampler.close()
    rmSync(stateDirectory, { recursive: true })
  }
})

test('even sufficient coverage cannot show a projection during a history repair', async () => {
  poll.mockResolvedValue([reading])
  const { sampler, stateDirectory } = setup(true)
  try {
    await vi.advanceTimersByTimeAsync(1000)
    expect(sampler.snapshot().prediction?.state).toBe('unavailable')
  } finally {
    await sampler.close()
    rmSync(stateDirectory, { recursive: true })
  }
})

test('a long chart can load while the six-hour estimate tracks the live direction', async () => {
  poll.mockImplementation(async () => [{ ...reading, at: Date.now(), battery: 3000 }])
  const { sampler, stateDirectory } = setup(false, true)
  try {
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
  } finally {
    await sampler.close()
    rmSync(stateDirectory, { recursive: true })
  }
})
