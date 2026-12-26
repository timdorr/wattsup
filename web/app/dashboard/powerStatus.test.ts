import { expect, test } from 'vitest'

import type { RecentPower } from '../../model'

import { powerStatus } from './powerStatus'

const readings: RecentPower = {
  solar: { at: 1000, watts: 0 },
  home: { at: 1500, watts: 4000 },
  battery: { at: 1500, watts: -2000 },
  grid: { at: 1000, watts: 6000 },
}

test('warns by measurement age and keeps a measured zero', () => {
  expect(powerStatus(readings, 15_999, 0).delayed).toEqual([])
  expect(powerStatus(readings, 16_000, 0)).toEqual({
    delayed: ['solar', 'grid'],
    latest: 1500,
    unavailable: false,
  })
  expect(powerStatus(readings, 16_500, 0).unavailable).toBe(true)
})

test('an old snapshot is already delayed when a new viewer opens it', () => {
  const status = powerStatus(readings, 90_000, 90_000)
  expect(status.unavailable).toBe(true)
  expect(status.latest).toBe(1500)
})

test('waits for the first measurements without inventing a last update time', () => {
  expect(powerStatus({}, 14_999, 0).delayed).toEqual([])
  expect(powerStatus({}, 15_000, 0)).toMatchObject({ unavailable: true, latest: null })
})
