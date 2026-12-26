import type { Point, Series } from './series'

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

// Search the same timestamped points that form the SVG. No segment
// exists outside a run, even if another run has values on the other side.
export function interpolatedValue(series: Series, at: number): number | null {
  const points = series.runs.find((run) => run[0].x <= at && at <= run[run.length - 1].x)
  if (!points) return null

  let low = 0
  let high = points.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (points[mid].x < at) low = mid + 1
    else high = mid
  }

  const b = points[low]
  if (b.x === at) return b.y

  const a = points[low - 1]
  if (a.y === b.y) return a.y

  const before = points[low - 2]
  const after = points[low + 1]
  const startSlope = before ? tangent(before, a, b) : slope(a, b)
  const endSlope = after ? tangent(a, b, after) : slope(a, b)
  const { y1, y2 } = controls(a, b, startSlope, endSlope)

  const t = (at - a.x) / (b.x - a.x)
  const s = 1 - t
  return s ** 3 * a.y + 3 * s ** 2 * t * y1 + 3 * s * t ** 2 * y2 + t ** 3 * b.y
}

export function trace(
  series: Series,
  x: (at: number) => number,
  y: (value: number) => number,
  floor: number,
) {
  const project = (point: Point) => ({ x: x(point.x), y: y(point.y) })
  const points: (Point | null)[] = []
  let spikes = ''

  for (const run of series.runs) {
    if (points.length) points.push(null)
    for (const point of run) points.push(project(point))
  }

  for (const { at, low, high } of series.extrema) {
    spikes += `M${coordinate(x(at))} ${coordinate(y(low))}V${coordinate(y(high))}`
  }

  const tip = series.tip && project(series.tip)
  return { ...curve(points, floor), spikes, tip }
}
