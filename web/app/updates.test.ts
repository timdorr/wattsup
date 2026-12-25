import { expect, test } from 'vitest'

import type { Snapshot, Update } from '../model'
import { demo } from '../server/demo'
import { mergeUpdate } from '../store'
import { displayedSnapshot } from './useTelemetry'

function update(snapshot: Snapshot): Update {
  return { ...snapshot, reset: true, first: snapshot.history[0].at }
}

test('sparse changes repair an earlier bucket, advance the window and retain newer rows', () => {
  const start = demo('normal', '3h')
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
  }
  const result = mergeUpdate(start, repair)
  expect(result?.history).toHaveLength(540)
  expect(result?.history.slice(0, 2)).toEqual([repaired, third])
  expect(result?.history.slice(-2)).toEqual([latest, added])
  expect(mergeUpdate(result, repair)).toBe(result)
  expect(mergeUpdate(result, update(start))).toBe(result)
})

test('an incremental message for another range cannot replace the selected history', () => {
  const start = demo('dip', '1h')
  const current = demo('normal', '7d')
  expect(mergeUpdate(start, { ...update(current), reset: false })).toBe(start)
  expect(mergeUpdate(start, update(current))).toEqual(current)
})

test('a delayed loader can change the chart but cannot rewind live readings or totals', () => {
  const live = { ...demo('normal', '1h'), demo: false }
  const requested = { ...demo('dip', '30d'), demo: false }

  const displayed = displayedSnapshot(requested, live)
  expect(displayed.history).toBe(requested.history)
  expect(displayed.range).toBe('30d')
  expect(displayed.reading).toBe(live.reading)
  expect(displayed.today).toBe(live.today)
})

test('a reset at the same timestamp switches ranges before the next incremental update', () => {
  const next = demo('normal', '7d')
  const reset = mergeUpdate(demo(), update(next))
  expect(reset?.range).toBe('7d')

  const tick = { ...update(next), reset: false, history: [], now: next.now + 1000 }
  expect(mergeUpdate(reset, tick)?.now).toBe(tick.now)
})
