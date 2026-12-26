import type { Bucket, Values } from '../../model'

export interface Point {
  x: number
  y: number
}

export interface Series {
  runs: Point[][]
  extrema: { at: number; low: number; high: number }[]
  tip: Point | null
}

export type Traces = Record<keyof Values, Series>

// Whole-percent SOC readings form a staircase. Use the center of each
// plateau as the anchor for the smooth curve through those readings.
// Preserve both endpoints and the flat part of a long hold.
function chargeTrend(points: Point[]) {
  const shoulder = 5 * 60_000
  const trend: Point[] = []

  for (let i = 0; i < points.length; i++) {
    const first = points[i]
    while (points[i + 1]?.y === first.y) i++
    const last = points[i]

    const inset = Math.min(shoulder, (last.x - first.x) / 2)
    const from = first === points[0] ? first.x : first.x + inset
    const to = last === points.at(-1) ? last.x : last.x - inset

    trend.push({ x: from, y: first.y })
    if (to > from) trend.push({ x: to, y: first.y })
  }

  return trend
}

const fields = ['solar', 'home', 'battery', 'grid', 'soc'] as const

export function hasReading(bucket: Bucket) {
  return fields.some((key) => bucket[key] !== null)
}

// A missing meter does not break a run while another measurement
// (including zero) is still present. Only the site-wide gap limit applies.
function siteRuns(history: Bucket[], maxSpan: number) {
  const runs: Bucket[][] = []
  let current: Bucket[] = []

  for (const bucket of history) {
    if (!hasReading(bucket)) continue

    const previous = current.at(-1)
    if (!previous || bucket.at - previous.at > maxSpan) {
      current = []
      runs.push(current)
    }

    current.push(bucket)
  }

  return runs
}

function buildSeries(
  runs: Bucket[][],
  key: keyof Values,
  bucketMs: number,
  end: number,
  latest: Bucket | undefined,
) {
  const result: Series = { runs: [], extrema: [], tip: null }

  for (const run of runs) {
    const points: Point[] = []

    for (const bucket of run) {
      const value = bucket[key]
      if (value === null) continue

      const at = Math.min(end, bucket.measuredAt?.[key] ?? bucket.at + bucketMs)
      const point = { x: at, y: value }
      points.push(point)
      if (bucket === latest) result.tip = point

      // Extrema have no recorded order. Preserve large swings without
      // drawing a spike for each one-percent SOC transition.
      const low = bucket.min[key]
      const high = bucket.max[key]
      if (low === null || high === null || high === low) continue
      if (key === 'soc' && high - low <= 1) continue

      result.extrema.push({ at, low, high })
    }

    if (points.length) result.runs.push(key === 'soc' ? chargeTrend(points) : points)
  }

  return result
}

export function buildTraces(
  history: Bucket[],
  bucketMs: number,
  gapMs: number,
  end: number,
): Traces {
  const maxSpan = bucketMs + Math.min(gapMs, 2 * bucketMs)
  const runs = siteRuns(history, maxSpan)
  const series = (key: keyof Values) => buildSeries(runs, key, bucketMs, end, history.at(-1))

  return {
    solar: series('solar'),
    home: series('home'),
    battery: series('battery'),
    grid: series('grid'),
    soc: series('soc'),
  }
}
