import type { Latest, Outage } from '../server/db'

export const staleMs = 15_000
export const maxGapMs = 20_000

export function isFresh(sample: { at: number } | undefined, now: number) {
  return sample !== undefined && Math.abs(now - sample.at) < staleMs
}

export function ongoing(outages: Outage[]) {
  const last = outages.at(-1)
  return last?.end === null ? last : null
}

export function gridState(latest: Latest, outage: Outage | null, now: number) {
  if (!isFresh(latest.grid, now)) return 'unknown'
  return outage ? 'down' : 'up'
}
