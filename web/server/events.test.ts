import { expect, test } from 'vitest'

import type { Snapshot, Update } from '../model.ts'
import type { RangeKey } from '../ranges.ts'

import { fixture } from '../tests/fixtures.ts'
import { createEvents } from './events.ts'

test('subscribers share diffs per range and get a reset when history shifts backwards', async () => {
  const stream = createEvents()
  const short = fixture('normal', '1h')
  const long = fixture('normal', '30d')
  const connection = new AbortController()

  function viewer(snapshot: Snapshot) {
    const reader = stream.connect(connection.signal, snapshot).body!.getReader()

    return async (): Promise<Update> => {
      const { value } = await reader.read()
      return JSON.parse(new TextDecoder().decode(value).slice(6))
    }
  }

  const viewers = [viewer(short), viewer(long), viewer(short)]
  const receive = () => Promise.all(viewers.map((read) => read()))
  const initial = await receive()
  expect(initial.every((event) => event.reset)).toBe(true)

  const calls: RangeKey[] = []
  short.history[2] = { ...short.history[2], solar: 500 }
  short.dailyPower[1] = { ...short.dailyPower[1], imported: 7200 }
  stream.publish((range) => {
    calls.push(range)
    return range === '1h' ? short : long
  })

  expect(calls).toEqual(['1h', '30d'])
  const changes = await receive()
  expect(changes[0].history).toEqual([short.history[2]])
  expect(changes[0].dailyPower).toEqual([short.dailyPower[1]])
  expect(changes[1].dailyPower).toEqual([])
  expect(changes[1].history).toEqual([])
  expect(changes[2]).toEqual(changes[0])

  const older = fixture('dip', '1h')
  stream.publish((range) => (range === '1h' ? older : long))
  const restored = await receive()
  expect(restored[0].reset).toBe(true)
  expect(restored[0].history).toEqual(older.history)
  expect(restored[1].reset).toBe(false)

  long.dailyPower = [{ ...long.dailyPower[0], at: long.now + 86400000 }]
  stream.publish((range) => (range === '1h' ? older : long))
  const rollover = await receive()
  expect(rollover[1].reset).toBe(true)
  expect(rollover[1].dailyPower).toEqual(long.dailyPower)

  connection.abort()
})
