import type { BatteryEnergy, Reading } from '../app/model'

export type Sample = { at: number; watts: number }

// Each block owns only the intervals whose two observations are inside it.
// Retain the endpoints so adjacent blocks can be joined after compaction.
export interface BatteryBlock extends BatteryEnergy {
  first: Sample | null
  last: Sample | null
  end: number
  decay: number
  weight: number
}

// Allow two staggered retries (p99 device interval ~7.6 s). Only interpolate
// between measured endpoints. A longer break contributes no energy.
export const maxGap = 15_000

export function emptyBatteryBlock(end: number, windowMs: number): BatteryBlock {
  // On the default one-hour window the newest five minutes carry half the weight.
  const halfLifeMs = windowMs / 12

  return {
    first: null,
    last: null,
    wattHours: 0,
    coveredMs: 0,
    weightedPowerW: 0,
    end,
    decay: Math.LN2 / halfLifeMs,
    weight: 0,
  }
}

function addPower(block: BatteryBlock, watts: number, weight: number) {
  if (!weight) return

  block.weight += weight
  block.weightedPowerW += (watts - block.weightedPowerW) * (weight / block.weight)
}

function interval(total: BatteryBlock, a: Sample, b: Sample, start: number) {
  const elapsed = b.at - a.at
  if (elapsed <= 0 || elapsed > maxGap || b.at <= start) return

  const from = Math.max(start, a.at)
  const covered = b.at - from
  const watts = a.watts + (b.watts - a.watts) * ((from - a.at) / elapsed)

  // Actual energy and coverage stay unweighted.
  total.wattHours += ((watts + b.watts) / 2) * (covered / 3_600_000)
  total.coveredMs += covered

  // Integrate the same linear ramp against exponential decay. Its weighted
  // midpoint lies slightly closer to the newer sample. expm1 keeps the
  // difference between the endpoint weights accurate for short intervals.
  const span = covered * total.decay
  const mass = -Math.expm1(-span)
  const midpoint = 1 / mass - 1 / span
  const weight = mass * Math.exp((b.at - total.end) * total.decay)
  addPower(total, watts + (b.watts - watts) * midpoint, weight)
}

export function addBatterySample(block: BatteryBlock, row: Reading, start = -Infinity) {
  if (row.battery === null) return

  const sample = { at: row.at, watts: row.battery }
  if (block.last) interval(block, block.last, sample, start)
  block.first ??= sample
  block.last = sample
}

// A session is discovered newest first. Integrate each interval in time
// order without buffering and reversing several hours of observations.
export function prependBatterySample(block: BatteryBlock, sample: Sample) {
  if (block.first) interval(block, sample, block.first, -Infinity)
  block.first = sample
  block.last ??= sample
}

export function combineBattery(total: BatteryBlock, part: BatteryBlock, start: number) {
  if (!part.first) return

  if (total.last) interval(total, total.last, part.first, start)
  total.first ??= part.first
  total.last = part.last
  total.wattHours += part.wattHours
  total.coveredMs += part.coveredMs

  // Moving the reference time scales every weight in the cached block
  // equally, leaving its average intact.
  const decay = Math.exp((part.end - total.end) * total.decay)
  addPower(total, part.weightedPowerW, part.weight * decay)
}
