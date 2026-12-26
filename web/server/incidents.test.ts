import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { Reading } from '../model.ts'
import { createMonitor } from './incidents.ts'

const noon = Date.parse('2026-01-15T12:00:00Z')
const at = (seconds: number) => noon + seconds * 1000

let directory: string
let monitor: ReturnType<typeof createMonitor>
const messages: string[] = []

function start(webhook?: string, lossMs?: number) {
  monitor?.close()
  monitor = createMonitor({
    site: 'Home',
    timeZone: 'UTC',
    staleMs: 8_000,
    stateDirectory: directory,
    windows: lossMs === undefined ? undefined : { lossMs },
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

function sample(second: number, grid: number | null): Reading {
  return {
    at: at(second),
    solar: 1000,
    home: 2000,
    grid,
    gridAt: grid === null ? null : at(second),
    battery: 1000,
    soc: 79,
  }
}

function observe(first: number, last: number, watts: number | null) {
  for (let i = first; i <= last; i++) monitor.observe(sample(i, watts), at(i))
  return monitor.status(at(last))
}

test.each([1, -1, 0.1, -0.1, 6000, -6000])(
  '%i watts is immediately online and breaks a zero crossing in either direction',
  (watts) => {
    expect(observe(0, 0, watts).state).toBe('up')
    expect(observe(1, 10, 0).state).toBe('up')
    expect(observe(11, 11, -watts).state).toBe('up')
    expect(observe(12, 21, -0).since).toBeNull()
    expect(messages).toEqual([])
  },
)

test('opens at ten elapsed seconds of zero, not ten samples or a timer tick', () => {
  expect(observe(0, 9, 0).state).toBe('unknown')
  monitor.observe(sample(9.999, 0), at(10))
  monitor.observe(null, at(10))
  expect(monitor.status(at(10)).since).toBeNull()
  expect(messages).toEqual([])

  expect(observe(10, 10, 0)).toMatchObject({
    state: 'down',
    since: at(0),
    lastDown: at(10),
    outages: [{ start: at(0), end: null }],
  })
  expect(observe(11, 35, 0).lastDown).toBe(at(35))
  expect(messages).toEqual(['Home · Grid outage at 12:00 PM · Battery 79%'])
})

test('an old short loss setting cannot produce an early alert', () => {
  start(undefined, 3000)
  expect(observe(0, 9, 0).since).toBeNull()
  expect(observe(10, 10, 0).state).toBe('down')
})

test('a longer configured loss window is honored', () => {
  start(undefined, 12_000)
  expect(observe(0, 11, 0).since).toBeNull()
  expect(observe(12, 12, 0).state).toBe('down')
})

test('only distinct fresh meter times advance confirmation, independently of the site clock', () => {
  for (let second = 0; second <= 10; second++) {
    monitor.observe({ ...sample(second, 0), gridAt: at(0) }, at(second))
  }
  expect(monitor.status(at(10)).since).toBeNull()

  for (let second = 11; second <= 21; second++) {
    const row = { ...sample(second, 0), gridAt: at(second - 0.3) }
    monitor.observe(row, row.at)
    monitor.observe(row, row.at)
    monitor.observe(sample(second - 2, 1000), row.at)
  }
  expect(monitor.status(at(21)).since).toBe(at(10.7))
  expect(messages).toHaveLength(1)
})

test.each([null, NaN, Infinity])('invalid grid watts (%s) break a pending outage', (watts) => {
  observe(0, 8, 0)
  observe(9, 9, watts)
  expect(observe(10, 19, 0).since).toBeNull()
  expect(messages).toEqual([])
  expect(observe(20, 20, 0).since).toBe(at(10))
})

test.each([null, NaN, at(0), at(11)])(
  'unusable grid timestamp %s cannot confirm a loss',
  (gridAt) => {
    observe(0, 8, 0)
    monitor.observe({ ...sample(9, 0), gridAt }, at(9))
    expect(observe(10, 19, 0).since).toBeNull()
    expect(messages).toEqual([])
  },
)

test('missed sweeps restart confirmation but ordinary polling jitter is allowed', () => {
  observe(0, 8, 0)
  expect(observe(11, 19, 0).since).toBeNull()
  expect(messages).toEqual([])
  expect(observe(21, 21, 0).since).toBe(at(11))
})

test('old, future and duplicate site rows cannot create a grid incident', () => {
  for (let i = 0; i <= 12; i++) {
    monitor.observe(sample(i, 0), at(i + 10))
    monitor.observe(sample(i + 11, 0), at(i + 10))
  }
  expect(monitor.status(at(22)).state).toBe('unknown')
  expect(messages).toEqual([])
})

test('a fresh site feed cannot keep an old meter online', () => {
  observe(0, 1, -10)
  expect(observe(2, 5, null).state).toBe('up')
  expect(observe(6, 16, null).state).toBe('unknown')
  expect(observe(17, 17, 1).state).toBe('up')
  expect(messages).toEqual([])
})

test('a quick restart can display the last fresh flow without extending its age', () => {
  observe(0, 0, -10)
  start()
  expect(monitor.status(at(1)).state).toBe('unknown')
  monitor.observe(sample(0, -10), at(1))
  expect(monitor.status(at(1)).state).toBe('up')
  expect(monitor.status(at(9)).state).toBe('unknown')
  expect(messages).toEqual([])
})

test('a restart discards partial confirmation but preserves an open incident', () => {
  observe(0, 9, 0)
  start()
  monitor.observe(sample(9, 0), at(10))
  expect(observe(10, 19, 0).since).toBeNull()
  expect(observe(20, 20, 0).since).toBe(at(10))
  start()
  expect(monitor.status(at(21))).toMatchObject({ state: 'unknown', since: at(10) })
  expect(observe(21, 31, 0).state).toBe('down')
  expect(observe(32, 42, -10).state).toBe('up')
  expect(messages).toHaveLength(2)
})

test('any nonzero flow can restore the grid, and a new zero restarts that window', () => {
  observe(0, 10, 0)
  expect(observe(11, 20, 100).state).toBe('down')
  expect(observe(21, 22, 0).lastDown).toBe(at(22))
  expect(observe(23, 29, -10).state).toBe('down')
  expect(observe(30, 32, 10).state).toBe('down')
  expect(messages).toHaveLength(1)

  expect(observe(33, 45, 10)).toMatchObject({
    state: 'up',
    since: null,
    outages: [{ start: at(0), end: at(23) }],
  })
  expect(messages).toEqual([
    'Home · Grid outage at 12:00 PM · Battery 79%',
    'Home · Grid restored at 12:00 PM · Outage lasted 23 seconds',
  ])
})

test('a stale battery level is omitted from Slack', () => {
  observe(0, 9, 0)
  monitor.observe({ ...sample(10, 0), socAt: at(0) }, at(10))
  expect(messages).toEqual(['Home · Grid outage at 12:00 PM'])
})

test('missing meter data interrupts restoration and qualifies the outage duration', () => {
  observe(0, 10, 0)
  observe(11, 19, 500)
  observe(20, 20, null)
  expect(observe(21, 30, 500).since).toBe(at(0))
  expect(observe(31, 31, 500).state).toBe('up')
  expect(messages[1]).toContain('21 seconds between observations, coverage interrupted')
})

test('data failure and recovery never restore a grid outage without meter readings', () => {
  observe(0, 10, 0)
  monitor.observe(null, at(19))
  expect(monitor.status(at(19))).toMatchObject({
    state: 'unknown',
    since: at(0),
    lastDown: at(10),
    unavailableSince: null,
  })

  monitor.observe(null, at(39))
  expect(messages).toHaveLength(1)
  monitor.observe(sample(11, 10), at(40))
  expect(monitor.status(at(40)).unavailableSince).toBe(at(10))

  start()
  expect(monitor.status(at(41))).toMatchObject({
    state: 'unknown',
    lastGood: at(10),
    lastDown: at(10),
    since: at(0),
    unavailableSince: at(10),
  })
  observe(51, 52, null)
  monitor.observe(sample(52, null), at(61))
  expect(observe(62, 71, null).unavailableSince).toBe(at(10))
  expect(observe(72, 72, null)).toMatchObject({
    state: 'unknown',
    since: at(0),
    unavailableSince: null,
  })

  expect(observe(73, 83, -100).since).toBeNull()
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

test('Slack gets one opening and one recovery after their respective ten-second runs', async () => {
  const post = vi.fn<typeof fetch>().mockResolvedValue(new Response('ok'))
  vi.stubGlobal('fetch', post)
  start(webhook)

  observe(0, 0, 10)
  observe(1, 10, 0)
  observe(11, 11, -10)
  observe(12, 21, 0)
  expect(post).not.toHaveBeenCalled()

  observe(22, 30, 0)
  await vi.advanceTimersByTimeAsync(0)
  expect(post).toHaveBeenCalledOnce()

  observe(31, 40, -10)
  expect(post).toHaveBeenCalledOnce()
  observe(41, 50, 10)
  await vi.advanceTimersByTimeAsync(0)
  expect(post).toHaveBeenCalledTimes(2)
  expect(post.mock.calls[0][1]?.body).toContain('Grid outage at 12:00 PM')
  expect(post.mock.calls[1][1]?.body).toContain(
    'Grid restored at 12:00 PM · Outage lasted 19 seconds',
  )
})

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
  observe(0, 2, 10)
  start()

  monitor.observe(null, at(600))
  observe(605, 615, 10)
  expect(messages).toEqual([])
})

test('queued openings await current evidence and yield to recovery after downtime', async () => {
  const post = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', post)

  start(webhook)
  observe(0, 10, 0)
  await vi.advanceTimersByTimeAsync(0)
  monitor.observe(null, at(40))
  await vi.advanceTimersByTimeAsync(0)
  expect(post).toHaveBeenCalledTimes(2)

  monitor.close()
  await vi.advanceTimersByTimeAsync(600_000)
  post.mockClear().mockResolvedValue(new Response(null))

  start(webhook)
  monitor.observe(null, at(633))
  observe(634, 643, 10)
  expect(post).not.toHaveBeenCalled()

  observe(644, 644, 10)
  await vi.runAllTimersAsync()
  expect(post).toHaveBeenCalledTimes(2)
  for (const [, options] of post.mock.calls) expect(options?.body).toContain('restored')
})

test('dry run discards pending messages without repeating an open incident on cutover', async () => {
  const post = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', post)

  start(webhook)
  observe(0, 10, 0)
  await vi.advanceTimersByTimeAsync(0)
  expect(post).toHaveBeenCalledOnce()

  start()
  observe(11, 17, 0)
  start(webhook)
  observe(18, 30, 0)
  await vi.runAllTimersAsync()
  expect(post).toHaveBeenCalledOnce()
})
