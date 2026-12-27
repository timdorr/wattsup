import type { Values } from '../app/model'

export type BatteryMode = 'idle' | 'discharge' | 'solar' | 'ac' | 'mixed' | 'unknown'

export function batteryDirection(watts: number, deadbandW: number) {
  return Math.abs(watts) <= deadbandW ? 0 : Math.sign(watts)
}

// Load First supplies the house before the battery. Only the surplus from
// each source can explain charging. The schedule cannot tell us the source.
export function batteryMode(
  { battery, solar, home, grid }: Values,
  deadbandW: number,
): BatteryMode {
  if (battery === null || !Number.isFinite(battery)) return 'unknown'
  const direction = batteryDirection(battery, deadbandW)
  if (!direction) return 'idle'
  if (direction > 0) return 'discharge'
  if (solar === null || home === null || grid === null) return 'unknown'

  const charging = -battery
  const exported = Math.max(0, -grid)
  const solarSurplus = Math.max(0, solar - home - exported)
  const gridSurplus = Math.max(0, grid - Math.max(0, home - solar))

  // The load and battery meters sample at different times. Allow 5% of
  // load for skew plus 10% of charge for losses, capped so a single source
  // must still account for at least 80% of the charge.
  const allowance = home * 0.05 + charging * 0.1
  const tolerance = Math.min(charging * 0.2, Math.max(deadbandW, allowance))
  const required = charging - tolerance
  if (solarSurplus >= required && grid <= tolerance) return 'solar'
  if (gridSurplus >= required && solarSurplus <= tolerance) return 'ac'
  if (
    solarSurplus > tolerance &&
    gridSurplus > tolerance &&
    solarSurplus + gridSurplus >= required
  ) {
    return 'mixed'
  }

  return 'unknown'
}
