import type { Chart } from '../../server/dashboard'
import type { Point } from '../../server/db'
import { ranges, slotOf, type RangeKey } from '../ranges'

export function mergePoints(chart: Chart | undefined, tail: Point[], range: RangeKey) {
  const { slotMs, windowMs } = ranges[range]
  const first = tail.length ? slotOf(tail[0].at, slotMs) : Infinity
  const older = chart?.points.filter(({ at }) => slotOf(at, slotMs) < first) ?? []
  const points = [...older, ...tail]

  // One point before the window carries the lines to the left edge.
  const start = (points.at(-1)?.at ?? 0) - windowMs - slotMs
  return points.filter(({ at }) => at > start)
}

export function nearest(points: Point[], at: number): Point | undefined {
  let closest = points[0]
  for (const point of points) {
    if (Math.abs(point.at - at) <= Math.abs(closest.at - at)) closest = point
  }

  return closest
}

// A selection ends when its point leaves the window.
export function selected(points: Point[], cursor: { at: number } | null) {
  if (cursor && cursor.at >= points[0]?.at) return nearest(points, cursor.at)
}

// Whole percentages form a staircase. Draw through the middle of each step,
// but keep both ends of the line and the flat part of a long hold.
export function chargeTrend(points: Point[]) {
  const shoulder = 5 * 60_000
  const trend: Point[] = []

  for (let i = 0; i < points.length; i++) {
    const first = points[i]
    while (points[i + 1]?.soc === first.soc) i++
    const last = points[i]

    const inset = Math.min(shoulder, (last.at - first.at) / 2)
    const from = first === points[0] ? first.at : first.at + inset
    const to = last === points.at(-1) ? last.at : last.at - inset

    trend.push({ ...first, at: from })
    if (to > from) trend.push({ ...first, at: to })
  }

  return trend
}

export function trendAt(points: Point[], at: number) {
  const trend = chargeTrend(points)
  const index = trend.findIndex((point) => point.at >= at)
  const before = trend[index - 1]
  const after = trend[index]
  if (!before) return after.soc

  return before.soc + ((after.soc - before.soc) * (at - before.at)) / (after.at - before.at)
}
