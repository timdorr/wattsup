import { expect, test } from 'vitest'

import {
  isObservationRange,
  parseRange,
  predictionRange,
  rangeOptions,
  rangeSpec,
} from '../ranges.ts'

import { fixture } from '../tests/fixtures.ts'

test.each([
  ['5m', 5, 1000],
  ['15m', 15, 2000],
  ['30m', 30, 3000],
] as const)('%s uses its full selected window for predictions', (range, minutes, bucketMs) => {
  expect(parseRange(range)).toBe(range)
  expect(predictionRange(range)).toBe(range)
  expect(rangeSpec(range)).toMatchObject({
    label: `Last ${minutes} minutes`,
    windowMs: minutes * 60_000,
    bucketMs,
  })
})

test.each(rangeOptions)(
  '%s has a bounded, complete fixture window and the same live state',
  (range) => {
    const { bucketMs, bucketCount, windowMs } = rangeSpec(range)
    const snapshot = fixture('normal', range)
    const base = fixture()
    expect(snapshot.history).toHaveLength(bucketCount)
    expect(bucketCount).toBeLessThanOrEqual(720)
    expect(isObservationRange(range)).toBe(windowMs <= 3 * 3_600_000)
    expect(rangeSpec(predictionRange(range)).windowMs).toBe(Math.min(windowMs, 6 * 3_600_000))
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
    expect(isObservationRange(input)).toBe(false)
  }
})
