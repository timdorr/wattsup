import { expect, test } from 'vitest'

import { isFresh } from './freshness'

test.each([
  [0, true],
  [14_999, true],
  [15_000, false],
  [-2000, true],
  [-86_400_000, false],
])('a reading %i ms old is fresh: %s', (age, fresh) => {
  const now = Date.now()

  expect(isFresh({ at: now - age }, now)).toBe(fresh)
})
