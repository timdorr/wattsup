import { expect, test } from 'vitest'

import { formatDuration } from './duration'

test.each([
  [3.3792, '3h 23m'],
  [14.848, '14h 51m'],
  [1.6896, '1h 41m'],
  [30.72, '1d 7h'],
  [59 / 3600, '<1m'],
  [1 / 60, '1m'],
  [42 / 60, '42m'],
  [59.5 / 60, '1h 00m'],
  [4 + 8 / 60, '4h 08m'],
  [24 - 31 / 3600, '23h 59m'],
  [24 - 29 / 3600, '1d 0h'],
  [47.5, '2d 0h'],
  [54, '2d 6h'],
  [Infinity, ''],
  [NaN, ''],
  [-1, ''],
] as const)('formats %s hours as %s', (hours, expected) => {
  expect(formatDuration(hours)).toBe(expected)
})
