import { staleMs } from '../../app/freshness.ts'

export interface Charge {
  id: number
  at: number
  soc: number
}

// The bank is shared. Require fresh samples from all four links, in device
// order, but use the newest SOC. Keep the oldest timestamp for auditing.
export function sharedCharge(at: number, units: Charge[]) {
  if (
    units.length !== 4 ||
    units.some(
      (u, i) =>
        u.id !== i + 1 ||
        !Number.isInteger(u.soc) ||
        u.soc < 20 ||
        u.soc > 100 ||
        !Number.isFinite(u.at) ||
        u.at > at ||
        at - u.at >= staleMs,
    )
  )
    return null

  const newest = units.reduce((a, b) => (b.at > a.at ? b : a))
  return { soc: newest.soc, observedAt: Math.min(...units.map((u) => u.at)), units: [...units] }
}
