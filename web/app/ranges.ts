const second = 1000
const minute = 60 * second
const hour = 60 * minute
const day = 24 * hour

export const ranges = {
  '5m': { label: 'Last 5 minutes', windowMs: 5 * minute, slotMs: 5 * second },
  '15m': { label: 'Last 15 minutes', windowMs: 15 * minute, slotMs: 5 * second },
  '30m': { label: 'Last 30 minutes', windowMs: 30 * minute, slotMs: 5 * second },
  '1h': { label: 'Last hour', windowMs: hour, slotMs: 5 * second },
  '3h': { label: 'Last 3 hours', windowMs: 3 * hour, slotMs: 20 * second },
  '6h': { label: 'Last 6 hours', windowMs: 6 * hour, slotMs: 30 * second },
  '12h': { label: 'Last 12 hours', windowMs: 12 * hour, slotMs: minute },
  '24h': { label: 'Last 24 hours', windowMs: day, slotMs: 2 * minute },
  '2d': { label: 'Last 2 days', windowMs: 2 * day, slotMs: 5 * minute },
  '7d': { label: 'Last 7 days', windowMs: 7 * day, slotMs: 15 * minute },
  '14d': { label: 'Last 14 days', windowMs: 14 * day, slotMs: 30 * minute },
  '30d': { label: 'Last 30 days', windowMs: 30 * day, slotMs: hour },
}

export type RangeKey = keyof typeof ranges

export const rangeKeys = Object.keys(ranges) as RangeKey[]

export const defaultRange: RangeKey = '1h'

export function parseRange(input: unknown): RangeKey {
  return rangeKeys.find((key) => key === input) ?? defaultRange
}

// Longer charts would let old charge cycles dominate today's estimate.
export function predictionRange(range: RangeKey): RangeKey {
  return ranges[range].windowMs <= ranges['6h'].windowMs ? range : '6h'
}

// The part of the chart that arrives every second.
export const tailMs = 2 * minute

// A point is stamped with the end of its last frame, so slots exclude their start.
export function slotOf(at: number, slotMs: number) {
  return Math.ceil(at / slotMs)
}
