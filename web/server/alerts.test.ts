import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { createAlerts } from './alerts'
import type { Outage } from './db'

function clock(time: string) {
  return Date.parse(`2026-11-13T${time}-05:00`)
}

let directory: string
let path: string
let outages: Outage[]
let postgres: 'up' | 'down'
let silentSince: number | null
let slack: number
let delivered: string[]
let check: (now: number) => Promise<void>

function start() {
  let now = 0

  async function query<Result>(result: () => Result) {
    if (postgres === 'down') throw new Error('Postgres is down')
    return result()
  }

  async function send(text: string) {
    if (slack === 200) delivered.push(text)
    return slack
  }

  const run = createAlerts(
    path,
    'Home',
    {
      latest: () =>
        query(() => ({
          soc: { value: 79, at: now },
          grid: { value: 0, at: silentSince ?? now },
        })),
      outages: () => query(() => outages),
    },
    send,
  )

  check = (at) => {
    now = at
    return run(at)
  }
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'alerts-'))
  path = join(directory, 'alerts.json')
  outages = [{ start: clock('09:00:00'), lastDown: clock('09:05:00'), end: clock('09:05:00') }]
  postgres = 'up'
  silentSince = null
  slack = 200
  delivered = []
  start()
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true })
})

test('reports each outage once, and only its end when Slack was unreachable until then', async () => {
  await check(clock('12:00:00'))
  expect(delivered).toEqual([])

  const [past] = outages
  const first = { start: clock('12:05:00'), lastDown: clock('12:05:15'), end: null }
  outages = [past, first]
  await check(clock('12:05:20'))
  expect(delivered.splice(0)).toEqual(['Home · Grid outage at 12:05 PM · Battery 79%'])

  start()
  const late = { ...first, start: clock('12:04:55'), lastDown: clock('12:05:25') }
  outages = [past, late]
  await check(clock('12:05:30'))
  expect(delivered).toEqual([])

  const ended = { ...late, end: clock('12:05:40') }
  outages = [past, ended]
  await check(clock('12:05:50'))
  await check(clock('12:06:00'))
  expect(delivered.splice(0)).toEqual([
    'Home · Grid restored at 12:05 PM · Outage lasted 40 seconds',
  ])

  slack = 503
  const second = { start: clock('13:00:00'), lastDown: clock('13:00:15'), end: null }
  outages = [past, ended, second]
  await check(clock('13:00:20'))
  start()
  outages = [past, ended, { ...second, end: clock('13:20:00') }]
  await check(clock('13:20:10'))
  expect(delivered).toEqual([])

  slack = 200
  await check(clock('13:20:20'))
  await check(clock('13:20:30'))
  expect(delivered).toEqual(['Home · Grid restored at 1:20 PM · Outage lasted 20 minutes'])
})

test('reports lost data after 30 seconds of failing queries, and how long it was gone', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await check(clock('12:00:00'))

  postgres = 'down'
  await check(clock('12:00:20'))
  expect(delivered).toEqual([])

  await check(clock('12:00:30'))
  expect(delivered.splice(0)).toEqual([
    'Home · Solar monitoring data unavailable · Last reading at 12:00 PM',
  ])

  start()
  await check(clock('12:00:40'))
  expect(delivered).toEqual([])

  postgres = 'up'
  outages = [{ start: clock('12:01:00'), lastDown: clock('12:03:00'), end: clock('12:03:00') }]
  await check(clock('12:05:00'))
  await check(clock('12:05:10'))
  expect(delivered).toEqual([
    'Home · Solar monitoring restored at 12:05 PM · Data unavailable for 5 minutes',
    'Home · Grid restored at 12:03 PM · Outage lasted 2 minutes',
  ])
})

test('reports lost data when one inverter stops while the others still report SOC', async () => {
  await check(clock('12:00:00'))

  silentSince = clock('12:00:05')
  await check(clock('12:00:30'))
  expect(delivered).toEqual([])

  await check(clock('12:00:40'))
  silentSince = null
  await check(clock('12:10:05'))
  expect(delivered).toEqual([
    'Home · Solar monitoring data unavailable · Last reading at 12:00 PM',
    'Home · Solar monitoring restored at 12:10 PM · Data unavailable for 10 minutes',
  ])
})
