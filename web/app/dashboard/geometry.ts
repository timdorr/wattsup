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

    // Bézier handles one third of the way along x make time linear.
    const dx = (b.x - a.x) / 3
    const start = `${coordinate(a.x + dx)} ${coordinate(a.y + dx * startSlope)}`
    const end = `${coordinate(b.x - dx)} ${coordinate(b.y - dx * endSlope)}`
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
  const tolerance = Math.min(gapMs, 2 * bucketMs)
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
    if (previous !== undefined && bucket.at - previous > bucketMs + tolerance) {
      points.push(null)
    }

    previous = bucket.at
    const at = bucket.measuredAt?.[key] ?? bucket.at + bucketMs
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
