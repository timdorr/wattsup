import { expect, test } from 'vitest'

import { currentSchedule, isFresh } from './freshness'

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

test('overnight settings expire three minutes after they were read', () => {
  const observedAt = Date.now()
  const schedule = {
    state: 'ready' as const,
    observedAt,
    targetSoc: 85,
    permitted: true,
    startsAt: observedAt + 3_600_000,
    endsAt: observedAt + 7_200_000,
  }

  expect(currentSchedule(schedule, observedAt + 179_999)).toBe(schedule)
  expect(currentSchedule(schedule, observedAt + 180_000)).toEqual({ state: 'stale' })
})
