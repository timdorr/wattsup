import type { Bucket, Values } from '../../model'

interface Point {
  x: number
  y: number
}

function slope(a: Point, b: Point) {
  return a.x === b.x ? 0 : (b.y - a.y) / (b.x - a.x)
}

// Flatten at turning points. Limiting the shared tangent to twice either
// adjacent slope keeps each cubic monotone, including around zero.
function tangent(a: Point, b: Point, c: Point) {
  const left = slope(a, b)
  const right = slope(b, c)
  if (left * right <= 0) return 0

  const limit = 2 * Math.min(Math.abs(left), Math.abs(right))
  return Math.sign(left) * Math.min(Math.abs(slope(a, c)), limit)
}

function coordinate(value: number) {
  return Math.round(value * 1000) / 1000
}

// Bézier handles one third of the way along x make time linear. Both the
// SVG and the hover readout use these same two control values.
function controls(a: Point, b: Point, startSlope: number, endSlope: number) {
  const dx = (b.x - a.x) / 3
  return { dx, y1: a.y + dx * startSlope, y2: b.y - dx * endSlope }
}

function segment(points: Point[]) {
  const first = points[0]
  let path = `M${first.x} ${first.y}`
  if (points.length === 1) return path + 'h0'

  let startSlope = slope(first, points[1])
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const next = points[i + 1]
    const endSlope = next ? tangent(a, b, next) : slope(a, b)

    const { dx, y1, y2 } = controls(a, b, startSlope, endSlope)
    const start = `${coordinate(a.x + dx)} ${coordinate(y1)}`
    const end = `${coordinate(b.x - dx)} ${coordinate(y2)}`
    path += `C${start} ${end} ${b.x} ${b.y}`
    startSlope = endSlope
  }

  return path
}

export function curve(points: readonly (Point | null)[], floor: number) {
  let line = ''
  let fill = ''
  const run: Point[] = []

  function finish() {
    if (!run.length) return

    const path = segment(run)
    line += path
    fill += `${path}V${floor}H${run[0].x}Z`
    run.length = 0
  }

  for (const point of points) {
    if (point) run.push({ x: coordinate(point.x), y: coordinate(point.y) })
    else finish()
  }

  finish()

  return { line, fill }
}

function sampleTime(bucket: Bucket, key: keyof Values, bucketMs: number) {
  return bucket.measuredAt?.[key] ?? bucket.at + bucketMs
}

function maxSpan(bucketMs: number, gapMs: number) {
  return bucketMs + Math.min(gapMs, 2 * bucketMs)
}

export function interpolatedValue(
  history: Bucket[],
  key: keyof Values,
  at: number,
  end: number,
  bucketMs: number,
  gapMs: number,
): number | null {
  if (at > end) return null

  const span = maxSpan(bucketMs, gapMs)
  const time = (bucket: Bucket) => Math.min(end, sampleTime(bucket, key, bucketMs))

  // Find the segment under the cursor. Its tangents depend only on the
  // immediate neighbors in this run, so a pointer move needn't redraw it.
  let low = 0
  let high = history.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (time(history[mid]) < at) low = mid + 1
    else high = mid
  }

  function neighbor(index: number, direction: 1 | -1, origin: number) {
    for (let i = index; history[i]; i += direction) {
      const bucket = history[i]
      if (Math.abs(bucket.at - origin) > span) break

      const value = bucket[key]
      if (value !== null) return { x: time(bucket), y: value, at: bucket.at, index: i }
    }
  }

  if (low === history.length) return null
  const b = neighbor(low, 1, history[low].at)
  if (!b) return null
  if (b.x === at) return b.y

  const a = neighbor(low - 1, -1, b.at)
  if (!a) return null

  const before = neighbor(a.index - 1, -1, a.at)
  const after = neighbor(b.index + 1, 1, b.at)
  const startSlope = before ? tangent(before, a, b) : slope(a, b)
  const endSlope = after ? tangent(a, b, after) : slope(a, b)
  const { y1, y2 } = controls(a, b, startSlope, endSlope)

  const t = (at - a.x) / (b.x - a.x)
  const s = 1 - t
  return s ** 3 * a.y + 3 * s ** 2 * t * y1 + 3 * s * t ** 2 * y2 + t ** 3 * b.y
}

export function trace(
  history: Bucket[],
  key: keyof Values,
  x: (at: number) => number,
  y: (value: number) => number,
  floor: number,
  bucketMs: number,
  gapMs: number,
) {
  const points: (Point | null)[] = []
  const span = maxSpan(bucketMs, gapMs)
  let previous: number | undefined
  let tip: Point | null = null
  let spikes = ''

  for (const bucket of history) {
    const value = bucket[key]
    if (value === null) {
      tip = null
      continue
    }

    // Buckets can be empty or absent. A gap is eligible only once we have
    // both endpoints. Nothing is drawn beyond the last actual value.
    if (previous !== undefined && bucket.at - previous > span) {
      points.push(null)
    }

    previous = bucket.at
    const at = sampleTime(bucket, key, bucketMs)
    tip = { x: x(at), y: y(value) }
    points.push(tip)

    // The extrema have no recorded order. A separate range mark leaves
    // the sign changes of the measured series intact.
    const low = bucket.min[key]
    const high = bucket.max[key]
    if (low !== null && high !== null && low !== high) {
      spikes += `M${coordinate(tip.x)} ${coordinate(y(low))}V${coordinate(y(high))}`
    }
  }

  return { ...curve(points, floor), spikes, tip }
}
