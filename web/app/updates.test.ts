import { expect, test } from 'vitest'

import type { Snapshot, Update } from '../model'
import { fixture } from '../tests/fixtures'
import { mergeUpdate } from '../store'
import { displayedSnapshot } from './useTelemetry'

function update(snapshot: Snapshot): Update {
  return { ...snapshot, reset: true, first: snapshot.history[0].at }
}

test('sparse changes repair an earlier bucket, advance the window and retain newer rows', () => {
  const start = fixture('normal', '3h')
  const [, second, third] = start.history
  const latest = start.history.at(-1)!
  const repaired = { ...second, solar: 7000 }
  const added = { ...latest, at: latest.at + 20_000, solar: null }

  const repair = {
    ...update(start),
    reset: false,
    now: start.now + 20_000,
    first: second.at,
    history: [repaired, added],
    dailyPower: [{ ...start.dailyPower[3], exported: 2210 }],
  }
  const result = mergeUpdate(start, repair)
  expect(result?.dailyPower).toHaveLength(start.dailyPower.length)
  expect(result?.dailyPower[3].exported).toBe(2210)
  expect(result?.history).toHaveLength(540)
  expect(result?.history.slice(0, 2)).toEqual([repaired, third])
  expect(result?.history.slice(-2)).toEqual([latest, added])
  expect(mergeUpdate(result, repair)).toBe(result)
  expect(mergeUpdate(result, update(start))).toBe(result)
})

test('an incremental message for another range cannot replace the selected history', () => {
  const start = fixture('dip', '1h')
  const current = fixture('normal', '7d')
  expect(mergeUpdate(start, { ...update(current), reset: false })).toBe(start)
  expect(mergeUpdate(start, update(current))).toEqual(current)
})

test('a delayed loader can change the chart but cannot rewind live readings or totals', () => {
  const live = { ...fixture('normal', '1h') }
  const requested = { ...fixture('dip', '30d') }

  const displayed = displayedSnapshot(requested, live)
  expect(displayed.history).toBe(requested.history)
  expect(displayed.range).toBe('30d')
  expect(displayed.reading).toBe(live.reading)
  expect(displayed.today).toBe(live.today)
  expect(displayed.prediction?.state).toBe('unavailable')
})

test('a reset at the same timestamp switches ranges before the next incremental update', () => {
  const next = fixture('normal', '7d')
  const reset = mergeUpdate(fixture(), update(next))
  expect(reset?.range).toBe('7d')

  const tick = { ...update(next), reset: false, history: [], now: next.now + 1000 }
  expect(mergeUpdate(reset, tick)?.now).toBe(tick.now)
})

test('a reconnect retains newer display samples until the server catches up', () => {
  const current = fixture()
  const previous = current.recentPower
  const event = update(current)
  event.now += 60_000
  event.reading = null
  event.recentPower = {
    solar: { at: current.now - 1000, watts: 0 },
    grid: { at: event.now, watts: 0 },
  }

  const reset = mergeUpdate(current, event)!
  expect(reset.recentPower).toEqual({ ...previous, grid: event.recentPower.grid })
  expect(reset.reading).toBeNull()
  expect(event.recentPower.home).toBeUndefined()

  const tick = { ...event, reset: false, now: event.now + 1000, recentPower: {} }
  expect(mergeUpdate(reset, tick)?.recentPower).toEqual(reset.recentPower)
})
