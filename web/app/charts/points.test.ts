import { expect, test } from 'vitest'

import type { Point } from '../../server/db'
import { ranges } from '../ranges'

import { mergePoints } from './points'

const noon = Date.parse('2026-01-15T17:00:00Z')
const { slotMs, windowMs } = ranges['24h']

function point(at: number, solar = 0): Point {
  return { at, solar, home: 0, battery: 0, grid: 0, soc: 50 }
}

function chart(...points: Point[]) {
  return { now: noon, points, today: [] }
}

test('the tail replaces the partial slot at the end of the chart', () => {
  const full = point(noon)
  const partial = point(noon + 5000, 1)
  const tail = [point(noon + 65_000, 2), point(noon + slotMs + 5000, 3)]

  expect(mergePoints(chart(full, partial), tail, '24h')).toEqual([full, ...tail])
})

test('either the chart or the tail can be missing', () => {
  const points = [point(noon), point(noon + slotMs)]

  expect(mergePoints(chart(...points), [], '24h')).toEqual(points)
  expect(mergePoints(undefined, points, '24h')).toEqual(points)
  expect(mergePoints(undefined, [], '24h')).toEqual([])
})

test('one point is kept beyond the start of the window', () => {
  const start = noon - windowMs
  const old = [point(start - slotMs - 5000), point(start - 5000), point(start + slotMs - 5000)]

  expect(mergePoints(chart(...old), [point(noon)], '24h')).toEqual([
    ...old.slice(1),
    point(noon),
  ])
})
