import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { Reading } from '../model.ts'
import { createMonitor } from './incidents.ts'

const noon = Date.parse('2026-01-15T12:00:00Z')
const at = (seconds: number) => noon + seconds * 1000
const exchange = { minimumW: 100, confirmMs: 3000, holdMs: 90_000 }

let directory: string
let monitor: ReturnType<typeof createMonitor>
const messages: string[] = []

function start(webhook?: string, meter?: typeof exchange) {
  monitor?.close()
  monitor = createMonitor({
    site: 'Home',
    timeZone: 'UTC',
    staleMs: 8_000,
    stateDirectory: directory,
    exchange: meter,
    webhook,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  messages.length = 0
  vi.spyOn(console, 'info').mockImplementation((mode, text) => {
    expect(mode).toBe('Dry run:')
    messages.push(text)
  })

  directory = mkdtempSync(join(tmpdir(), 'incident-'))
  start()
})

afterEach(() => {
  monitor.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true })
})

function sample(second: number, utility: Reading['utility']): Reading {
  return {
    at: at(second),
    utility,
    backup: utility === 'down',
    solar: 1000,
    home: 2000,
    grid: 0,
    battery: 1000,
    soc: 79,
  }
}

function observe(first: number, last: number, utility: Reading['utility']) {
  for (let i = first; i <= last; i++) monitor.observe(sample(i, utility), at(i))
  return monitor.status(at(last))
}

test('zero exchange and battery discharge say nothing about utility presence', () => {
  expect(observe(0, 10, null).state).toBe('unknown')
  expect(observe(11, 20, 'up').state).toBe('up')

  observe(21, 23, 'down')
  observe(24, 24, 'up')
  observe(25, 27, 'down')
  observe(28, 28, null)
  expect(observe(29, 31, 'down').since).toBeNull()
  expect(messages).toEqual([])
})

function flow(second: number, grid: number | null, utility: Reading['utility'] = null) {
  const row = { ...sample(second, utility), grid, gridAt: at(second) }
  monitor.observe(row, row.at)
  return monitor.status(row.at)
}

test('only a configured utility meter can imply a connection', () => {
  for (let i = 0; i < 10; i++) expect(flow(i, 5000).state).toBe('unknown')
  expect(flow(10, 0, 'up')).toMatchObject({ state: 'up', evidence: 'verified' })
  expect(flow(11, null, 'up').state).toBe('up')
})

test.each([1, -1, 100, -5000])(
  'the first fresh %i W starts Online without an alert',
  (watts) => {
    start(undefined, exchange)
    expect(flow(0, null).state).toBe('unknown')
    expect(flow(1, watts)).toMatchObject({ state: 'up', evidence: 'inferred', since: null })

    for (let i = 2; i <= 91; i++) flow(i, 0)
    expect(monitor.status(at(91)).state).toBe('up')
    expect(flow(92, watts).state).toBe('unknown')
    expect(messages).toEqual([])
  },
)

test('a quick restart can reuse a fresh meter reading without extending its age', () => {
  start(undefined, exchange)
  flow(0, -10)
  start(undefined, exchange)
  expect(monitor.status(at(1)).state).toBe('unknown')

  monitor.observe({ ...sample(0, null), grid: -10 }, at(1))
  expect(monitor.status(at(1))).toMatchObject({ state: 'up', evidence: 'inferred' })
  expect(monitor.status(at(9)).state).toBe('unknown')
  expect(messages).toEqual([])
})

test('startup rejects old, future and invalid meter observations', () => {
  start(undefined, exchange)
  monitor.observe({ ...sample(0, null), grid: 10 }, at(10))

  for (const [i, gridAt] of [null, at(0), at(30), NaN].entries()) {
    monitor.observe({ ...sample(10 + i, null), grid: 10, gridAt }, at(10 + i))
    expect(monitor.status(at(10 + i)).state).toBe('unknown')
  }
  expect(flow(14, NaN).state).toBe('unknown')
  expect(flow(15, 0).state).toBe('unknown')
  expect(flow(16, 10).state).toBe('unknown')
})

test.each(['isolated', 'conflict', 'down'] as const)(
  'startup flow cannot override a %s indication',
  (signal) => {
    start(undefined, exchange)
    expect(flow(0, 10, signal).state).toBe('unknown')
    expect(flow(1, 10).state).toBe('unknown')
    expect(messages).toEqual([])
  },
)

test.each([100, -100])(
  'sustained %i watts confirms and ages out on a balanced grid',
  (watts) => {
    start(undefined, exchange)
    expect(flow(-1, 0).state).toBe('unknown')

    for (let i = 0; i < 3; i++) expect(flow(i, watts).state).toBe('unknown')
    expect(flow(3, watts)).toMatchObject({ state: 'up', evidence: 'inferred' })

    for (let i = 4; i <= 93; i++) expect(flow(i, 0).state).toBe('up')
    expect(flow(94, 0)).toMatchObject({ state: 'unknown', evidence: 'unknown', since: null })
    expect(messages).toEqual([])
  },
)

test('a missing grid sweep pauses confirmation without crediting the gap', () => {
  start(undefined, exchange)
  flow(0, 0)
  flow(1, -500)
  flow(2, -500)
  flow(3, -500)

  for (let i = 4; i <= 7; i++) expect(flow(i, null).state).toBe('unknown')
  expect(flow(8, -500).state).toBe('unknown')
  expect(flow(9, -500).evidence).toBe('inferred')

  for (let i = 10; i <= 14; i++) expect(flow(i, null).state).toBe('up')
  expect(messages).toEqual([])
})

test('a longer gap or reversal discards the previous confirmation progress', () => {
  start(undefined, exchange)
  flow(0, 0)
  for (let i = 1; i <= 3; i++) flow(i, 500)
  flow(4, null)
  expect(flow(9, 500).state).toBe('unknown')
  expect(flow(10, 500).state).toBe('unknown')
  flow(11, null)
  expect(flow(12, -500).state).toBe('unknown')
  expect(flow(14, -500).state).toBe('unknown')
  expect(flow(15, -500).state).toBe('up')
})

test('a pair of isolated spikes cannot confirm a connection across a missing sweep', () => {
  start(undefined, exchange)
  flow(0, 0)
  for (let i = 1; i <= 12; i++) {
    expect(flow(i, i % 2 ? 500 : null).state).toBe('unknown')
  }
})

test('noise and changes of direction restart pending confirmation', () => {
  start(undefined, exchange)
  expect(flow(-1, 0).state).toBe('unknown')
  const readings = [99, -99, 99, -99, 100, 500, -500, -100, 0, -500, -500, -500]
  readings.forEach((watts, i) => expect(flow(i, watts).state).toBe('unknown'))
  expect(flow(12, -500).state).toBe('up')

  // An isolated spike must not refresh the hold period.
  for (let i = 13; i <= 102; i++) flow(i, i === 80 ? 2000 : 10)
  expect(flow(103, 0).state).toBe('unknown')
})

test('new non-meter observations cannot confirm or indefinitely retain an inference', () => {
  start(undefined, exchange)
  expect(flow(-1, 0).state).toBe('unknown')
  for (let i = 0; i <= 4; i++) {
    monitor.observe({ ...sample(i, null), grid: 3000, gridAt: at(0) }, at(i))
  }
  expect(monitor.status(at(4)).state).toBe('unknown')

  expect(flow(5, 3000).state).toBe('unknown')
  for (let i = 6; i <= 8; i++) flow(i, 3000)
  expect(monitor.status(at(8)).evidence).toBe('inferred')
  for (let i = 9; i <= 17; i++) flow(i, null)
  expect(monitor.status(at(17)).state).toBe('unknown')
  expect(flow(18, 1000).state).toBe('unknown')
})

test('stale data clears inference and requires fresh reconfirmation', () => {
  start(undefined, exchange)
  for (let i = 0; i <= 3; i++) flow(i, 3000)
  expect(monitor.status(at(3)).state).toBe('up')

  monitor.observe(null, at(12))
  expect(monitor.status(at(12)).state).toBe('unknown')
  expect(flow(13, 3000).state).toBe('unknown')
  expect(flow(14, 0).state).toBe('unknown')
  expect(messages).toEqual([])
})

test.each(['conflict', 'isolated', 'down'] as const)(
  '%s with simultaneous utility exchange clears inference without opening an outage',
  (signal) => {
    start(undefined, exchange)
    for (let i = 0; i <= 3; i++) flow(i, 2000)
    expect(monitor.status(at(3)).state).toBe('up')

    for (let i = 4; i < 12; i++) {
      expect(flow(i, 2000, signal)).toMatchObject({ state: 'unknown', since: null })
    }
    expect(flow(12, 0).state).toBe('unknown')
    expect(messages).toEqual([])
  },
)

test('exchange cannot resolve an outage even after a data incident recovers', () => {
  start(undefined, exchange)
  expect(observe(0, 3, 'down').state).toBe('down')
  monitor.observe(null, at(33))
  start(undefined, exchange)

  for (let i = 34; i <= 50; i++) flow(i, 1000)
  expect(monitor.status(at(50))).toMatchObject({
    state: 'unknown',
    since: at(0),
    unavailableSince: null,
  })
  expect(messages).toHaveLength(3)

  expect(observe(51, 60, 'up').since).toBe(at(0))
  expect(observe(61, 61, 'up')).toMatchObject({
    state: 'up',
    evidence: 'verified',
    since: null,
  })
  expect(messages).toHaveLength(4)
})

test('distinct observations confirm loss and restoration at the first reliable timestamps', () => {
  observe(1, 2, 'down')
  monitor.observe(sample(2, 'down'), at(4))
  monitor.observe(sample(0, 'up'), at(4))
  expect(monitor.status(at(4)).since).toBeNull()

  const outage = observe(4, 7, 'down')
  expect(outage).toMatchObject({
    state: 'down',
    since: at(1),
    lastDown: at(7),
    backup: true,
    outages: [{ start: at(1), end: null }],
  })

  expect(observe(8, 17, 'up').since).toBe(at(1))
  observe(18, 19, 'down')
  expect(observe(20, 30, 'up')).toMatchObject({
    state: 'up',
    since: null,
    backup: false,
    outages: [{ start: at(1), end: at(20) }],
  })

  expect(messages).toEqual([
    'Home · Grid outage at 12:00 PM · Battery 79%',
    'Home · Grid restored at 12:00 PM · Outage lasted 19 seconds',
  ])
})

test('a query failure ages live values before opening a separate incident', () => {
  observe(0, 3, 'down')
  monitor.observe(null, at(12))
  expect(monitor.status(at(12))).toMatchObject({
    state: 'unknown',
    since: at(0),
    lastDown: at(3),
    backup: false,
    unavailableSince: null,
  })

  monitor.observe(null, at(32))
  expect(messages).toHaveLength(1)

  monitor.observe(sample(4, 'up'), at(33))
  monitor.observe(null, at(40))
  expect(monitor.status(at(40)).unavailableSince).toBe(at(3))
  expect(messages).toHaveLength(2)

  start()
  expect(monitor.status(at(41))).toMatchObject({
    state: 'unknown',
    lastGood: at(3),
    lastDown: at(3),
    since: at(0),
    unavailableSince: at(3),
  })

  monitor.observe(null, at(50))
  observe(51, 52, null)
  monitor.observe(sample(52, 'up'), at(61))
  expect(observe(62, 71, null).unavailableSince).toBe(at(3))
  expect(observe(72, 72, null)).toMatchObject({
    state: 'unknown',
    since: at(0),
    unavailableSince: null,
  })

  expect(observe(73, 83, 'up').since).toBeNull()
  expect(messages).toHaveLength(4)
  expect(messages[1]).toContain('Last reading at 12:00 PM')
  expect(messages[2]).toContain('Solar monitoring restored')
  expect(messages[3]).toContain('coverage interrupted')
})

test('an empty feed and failed queries start the same clock even before the first reading', () => {
  monitor.observe(null, at(0))
  start()

  monitor.observe(null, at(20))
  monitor.observe(null, at(30))
  monitor.observe(null, at(35))
  expect(messages).toEqual(['Home · Solar monitoring data unavailable · No readings yet'])

  expect(observe(36, 46, null).unavailableSince).toBeNull()
  expect(messages).toHaveLength(2)
})

const webhook =
  'https://hooks.slack.com/services/' + [1, 2, 3].map(() => crypto.randomUUID()).join('/')

test('retry deadlines survive restarts, acknowledgments retire work', async () => {
  const post = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok'))
  post.mockResolvedValueOnce(
    new Response(null, { status: 429, headers: { 'Retry-After': '15' } }),
  )
  vi.stubGlobal('fetch', post)

  start(webhook)
  monitor.observe(null, at(0))
  monitor.observe(null, at(30))
  await vi.advanceTimersByTimeAsync(0)

  const state = readFileSync(join(directory, 'incidents.json'), 'utf8')
  expect(state).not.toContain(webhook)

  start(webhook)
  monitor.observe(null, at(35))
  monitor.observe(null, at(44))
  await vi.advanceTimersByTimeAsync(14_999)
  expect(post).toHaveBeenCalledTimes(1)

  await vi.advanceTimersByTimeAsync(1)
  expect(post).toHaveBeenCalledTimes(2)

  start(webhook)
  monitor.observe(null, at(50))
  monitor.observe(null, at(60))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(post).toHaveBeenCalledTimes(2)
})

test('a delayed first query after restart does not trigger an obsolete data incident', () => {
  observe(0, 2, 'up')
  start()

  monitor.observe(null, at(600))
  observe(605, 615, 'up')
  expect(messages).toEqual([])
})

test('queued openings await current evidence and yield to recovery after downtime', async () => {
  const post = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', post)

  start(webhook)
  observe(0, 3, 'down')
  await vi.advanceTimersByTimeAsync(0)
  monitor.observe(null, at(33))
  await vi.advanceTimersByTimeAsync(0)
  expect(post).toHaveBeenCalledTimes(2)

  monitor.close()
  await vi.advanceTimersByTimeAsync(600_000)
  post.mockClear().mockResolvedValue(new Response(null))

  start(webhook)
  monitor.observe(null, at(633))
  observe(634, 643, 'up')
  expect(post).not.toHaveBeenCalled()

  observe(644, 644, 'up')
  await vi.runAllTimersAsync()
  expect(post).toHaveBeenCalledTimes(2)
  for (const [, options] of post.mock.calls) expect(options?.body).toContain('restored')
})

test('dry run discards pending messages without repeating an open incident on cutover', async () => {
  const post = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', post)

  start(webhook)
  observe(0, 3, 'down')
  await vi.advanceTimersByTimeAsync(0)
  expect(post).toHaveBeenCalledOnce()

  start()
  observe(4, 7, 'down')
  start(webhook)
  observe(8, 20, 'down')
  await vi.runAllTimersAsync()
  expect(post).toHaveBeenCalledOnce()
})
