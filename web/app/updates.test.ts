import { expect, test } from 'vitest'

import type { Bucket, Snapshot, Update } from '../model'
import { mergeUpdate } from '../store'

test('stream suffixes repair history and duplicates never rewind a newer frame', () => {
  const history = [1, 2, 3].map((at) => ({ at, solar: 100 }) as Bucket)
  const start = { now: 3, history } as Snapshot
  const repair = {
    now: 4,
    first: 2,
    from: 3,
    history: [
      { at: 3, solar: 200 },
      { at: 4, solar: null },
    ],
  } as Update

  const result = mergeUpdate(start, repair)
  expect(result.history).toEqual([history[1], ...repair.history])
  expect(mergeUpdate(result, repair)).toBe(result)
  expect(mergeUpdate(result, { ...repair, now: 1, from: null })).toBe(result)

  const reset = { ...repair, now: 10, from: null }
  expect(mergeUpdate(result, reset).history).toEqual(reset.history)
})
