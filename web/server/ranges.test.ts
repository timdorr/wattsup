import { expect, test } from 'vitest'

import { parseRange, rangeOptions, rangeSpec } from '../ranges.ts'
import { fixture } from '../tests/fixtures.ts'

test.each(rangeOptions)(
  '%s has a bounded, complete fixture window and the same live state',
  (range) => {
    const { bucketMs, bucketCount, windowMs } = rangeSpec(range)
    const snapshot = fixture('normal', range)
    const base = fixture()
    expect(snapshot.history).toHaveLength(bucketCount)
    expect(bucketCount).toBeLessThanOrEqual(720)
    expect(snapshot.history[0].at).toBe(snapshot.now - windowMs)
    expect(snapshot.history.at(-1)?.at).toBe(snapshot.now - bucketMs)
    expect(snapshot.reading).toEqual(base.reading)
    expect(snapshot.grid).toEqual(base.grid)
    expect(snapshot.today).toEqual(base.today)
  },
)

test('unlisted, malformed and repeated ranges default to the last hour', () => {
  for (const input of [null, undefined, '0', '1y', 'toString', '__proto__', ['7d', '3h']]) {
    expect(parseRange(input)).toBe('1h')
  }
})
