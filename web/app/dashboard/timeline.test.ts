import { expect, test } from 'vitest'

import { rangeOptions, rangeSpec } from '../../ranges'

import { timeline } from './timeline'

const zone = 'America/New_York'

test.each(rangeOptions)('%s has a bounded timeline aligned to the selected window', (range) => {
  const end = Date.parse('2026-01-15T17:30:00Z')
  const { windowMs, bucketMs } = rangeSpec(range)
  const axis = timeline(range, end, zone)

  expect(axis.bucketMs).toBe(bucketMs)
  expect(axis.position(end - windowMs)).toBe(0)
  expect(axis.position(end)).toBe(1)

  expect(axis.ticks.length).toBeLessThanOrEqual(8)
  const last = axis.ticks.at(-1)!
  if (windowMs >= 7 * 86_400_000) {
    expect(last.label).toMatch(/^Jan /)
    expect(axis.boundaries).toContain(last.at)
  } else {
    expect(last.label).toBe(range === '5m' || range === '15m' ? '12:30:00' : '12:30')
    if (windowMs >= 12 * 3_600_000) expect(last.detail).toBe('Jan 15')
  }
})

test.each([
  ['5m', '11:57:34', '11:58:24', '12:02:34'],
  ['15m', '11:47:34', '11:50:04', '12:02:34'],
  ['30m', '11:32', '11:37', '12:02'],
] as const)('%s ticks stay distinct across local midnight', (range, first, second, last) => {
  const end = Date.parse('2026-01-15T05:02:34Z')
  const axis = timeline(range, end, zone)
  const labels = axis.ticks.map((tick) => tick.label)

  expect(new Set(labels).size).toBe(labels.length)
  expect(labels[0]).toBe(first)
  expect(labels[1]).toBe(second)
  expect(labels.at(-1)).toBe(last)
  expect(axis.boundaries).toEqual([Date.parse('2026-01-15T05:00:00Z')])
  expect(axis.twoRows).toBe(false)
})

test('local day boundaries follow both DST transitions', () => {
  const hour = 3_600_000
  const spring = timeline('2d', Date.parse('2026-03-09T12:00Z'), zone)
  const autumn = timeline('2d', Date.parse('2026-11-02T12:00Z'), zone)

  expect(spring.boundaries[1] - spring.boundaries[0]).toBe(23 * hour)
  expect(autumn.boundaries[1] - autumn.boundaries[0]).toBe(25 * hour)
})

test('short ranges skip the spring gap and label the repeated autumn hour', () => {
  const spring = timeline('3h', Date.parse('2026-03-08T08:00Z'), zone)
  const autumn = timeline('3h', Date.parse('2026-11-01T07:00Z'), zone)

  expect(spring.ticks.map((tick) => tick.label)).not.toContain('2:00')

  const repeated = autumn.ticks.filter((tick) => tick.label === '1:00')
  expect(repeated.map((tick) => tick.detail)).toEqual(['EDT', 'EST'])
})
