import type { BatteryEnergy, Reading } from '../model.ts'

type Sample = { at: number; watts: number }

// Each block owns only the intervals whose two observations are inside it.
// Retain the endpoints so adjacent blocks can be joined after compaction.
export interface BatteryBlock extends BatteryEnergy {
  first: Sample | null
  last: Sample | null
}

// Allow two staggered retries (p99 device interval ~7.6 s). Only interpolate
// between measured endpoints. A longer break contributes no energy.
export const maxGap = 15_000

export function emptyBatteryBlock(): BatteryBlock {
  return { first: null, last: null, wattHours: 0, coveredMs: 0 }
}

function interval(total: BatteryEnergy, a: Sample, b: Sample, start: number) {
  const elapsed = b.at - a.at
  if (elapsed <= 0 || elapsed > maxGap || b.at <= start) return

  const from = Math.max(start, a.at)
  const covered = b.at - from
  const watts = a.watts + (b.watts - a.watts) * ((from - a.at) / elapsed)

  total.wattHours += ((watts + b.watts) / 2) * (covered / 3_600_000)
  total.coveredMs += covered
}

export function addBatterySample(block: BatteryBlock, row: Reading, start = -Infinity) {
  if (row.battery === null) return

  const sample = { at: row.at, watts: row.battery }
  if (block.last) interval(block, block.last, sample, start)
  block.first ??= sample
  block.last = sample
}

export function combineBattery(total: BatteryBlock, part: BatteryBlock, start: number) {
  if (!part.first) return

  if (total.last) interval(total, total.last, part.first, start)
  total.first ??= part.first
  total.last = part.last
  total.wattHours += part.wattHours
  total.coveredMs += part.coveredMs
}
