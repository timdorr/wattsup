import { clock } from './clock.ts'
import type { Measured } from './telemetry'

export function sufficientCoverage(coverage: number[], slots: number) {
  return (
    coverage.length === slots &&
    coverage.every((s) => s >= 240) &&
    coverage.reduce((a, b) => a + b, 0) >= 0.98 * slots * 300
  )
}

// Report the same exclusions used by the live scorer.
export function exclusion(measured: Measured) {
  const { slots } = clock(measured.start)
  for (const values of Object.values(measured)) {
    if (
      Array.isArray(values) &&
      (values.length !== slots.length || !values.every(Number.isFinite))
    )
      return 'missing telemetry'
  }
  if (!sufficientCoverage(measured.coverage, slots.length)) return 'insufficient coverage'
  if (measured.soc0[0] < 20 || measured.soc1[slots.length - 1] < 20) return 'SOC'
  let bypass = 0
  for (const [i, slot] of slots.entries()) {
    if (
      measured.soc[i] < 18 ||
      Math.abs(measured.soc0[i] - measured.soc1[i]) > 5 ||
      (i > 0 && Math.abs(measured.soc0[i] - measured.soc0[i - 1]) > 5)
    )
      return 'SOC'
    const gridOnly =
      slot >= 7 * 12 &&
      slot < 23 * 12 &&
      measured.soc[i] > 25 &&
      measured.imported[i] > 0.3 &&
      measured.discharge[i] < 0.05
    bypass = gridOnly ? bypass + 1 : 0
    if (bypass >= 6) return 'daytime override'
  }
  if (measured.zero.some((s) => s >= 10)) return 'possible outage'
  return null
}

export function valid(measured: Measured) {
  return exclusion(measured) === null
}
