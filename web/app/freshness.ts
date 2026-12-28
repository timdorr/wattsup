import type { Latest, Outage } from '../server/db'

export const staleMs = 15_000
export const maxGapMs = 20_000

const meters = ['solar', 'home', 'battery', 'grid'] as const

export function isFresh(sample: { at: number } | undefined, now: number, limit = staleMs) {
  return sample !== undefined && Math.abs(now - sample.at) < limit
}

export function powerStatus(latest: Latest, now: number) {
  const times = meters.flatMap((channel) => latest[channel]?.at ?? [])
  const delayed = meters.filter((channel) => !isFresh(latest[channel], now))

  return {
    newest: times.length ? Math.max(...times) : null,
    delayed,
    unavailable: delayed.length === meters.length,
  }
}

export function ongoing(outages: Outage[]) {
  const last = outages.at(-1)
  return last?.end === null ? last : null
}

export function gridState(latest: Latest, outage: Outage | null, now: number) {
  if (!isFresh(latest.grid, now)) return 'unknown'
  return outage ? 'down' : 'up'
}
