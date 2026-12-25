import type { Bucket, Values } from '../../model'

// Keep the representative trend and draw each bucket's extrema at its own x.
// A missing sample ends both the stroke and the fill at the same point.
export function trace(
  history: Bucket[],
  key: keyof Values,
  x: (at: number) => number,
  y: (value: number) => number,
  floor: number,
  bucketMs: number,
) {
  let line = ''
  let fill = ''
  let spikes = ''
  let segment = ''
  let start = 0
  let end = 0
  let previous: number | null = null
  let tip: { cx: number; cy: number } | null = null

  function finish() {
    if (!segment) return

    // A single measured bucket between two gaps still deserves a dot.
    line += start === end ? segment + 'h0' : segment
    fill += `${segment}V${floor}H${start}Z`
    segment = ''
  }

  for (const bucket of history) {
    const value = bucket[key]
    if (value === null || (previous !== null && bucket.at - previous > bucketMs)) finish()

    previous = bucket.at
    tip = null
    if (value === null) continue

    end = Number(x(bucket.at + bucketMs).toFixed(1))
    if (!segment) start = end

    tip = { cx: end, cy: Number(y(value).toFixed(1)) }
    segment += `${segment ? 'L' : 'M'}${end} ${tip.cy}`

    const low = bucket.min[key]
    const high = bucket.max[key]
    if (low !== null && high !== null && low !== high) {
      spikes += `M${end} ${y(low).toFixed(1)}V${y(high).toFixed(1)}`
    }
  }

  finish()
  return { line, fill, spikes, tip }
}
