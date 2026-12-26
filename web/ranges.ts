const minute = 60_000
const hour = 60 * minute
const day = 24 * hour

function interval(label: string, windowMs: number, bucketMs: number) {
  return { label, windowMs, bucketMs, bucketCount: windowMs / bucketMs }
}

const ranges = {
  '1h': interval('Last hour', hour, 5000),
  '3h': interval('Last 3 hours', 3 * hour, 20_000),
  '6h': interval('Last 6 hours', 6 * hour, 30_000),
  '12h': interval('Last 12 hours', 12 * hour, minute),
  '24h': interval('Last 24 hours', day, 2 * minute),
  '2d': interval('Last 2 days', 2 * day, 5 * minute),
  '7d': interval('Last 7 days', 7 * day, 15 * minute),
  '14d': interval('Last 14 days', 14 * day, 30 * minute),
  '30d': interval('Last 30 days', 30 * day, hour),
}

export type RangeKey = keyof typeof ranges

export const rangeOptions = Object.keys(ranges) as RangeKey[]

export const defaultRange: RangeKey = '1h'

export function parseRange(input: unknown): RangeKey {
  return rangeOptions.find((key) => key === input) ?? defaultRange
}

export function rangeSpec(range: RangeKey) {
  return ranges[range]
}

// Longer charts still show their full window. Limit the battery forecast
// to recent power so older charge cycles don't dominate today's estimate.
export function predictionRange(range: RangeKey) {
  return range === '1h' || range === '3h' ? range : '6h'
}
