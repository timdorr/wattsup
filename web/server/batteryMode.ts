import type { Values } from '../app/model'

export type BatteryMode = 'idle' | 'discharge' | 'solar' | 'ac' | 'mixed' | 'unknown'

// Load First supplies the house before the battery. Only the surplus from
// each source can explain charging. The schedule cannot tell us the source.
export function batteryMode(
  { battery, solar, home, grid }: Values,
  deadbandW: number,
): BatteryMode {
  if (battery === null || !Number.isFinite(battery)) return 'unknown'
  if (Math.abs(battery) <= deadbandW) return 'idle'
  if (battery > deadbandW) return 'discharge'
  if (solar === null || home === null || grid === null) return 'unknown'

  const charging = -battery
  const exported = Math.max(0, -grid)
  const solarSurplus = Math.max(0, solar - home - exported)
  const gridSurplus = Math.max(0, grid - Math.max(0, home - solar))

  // Allow for skew and conversion losses, but require most of the measured
  // charge to be accounted for even when power is just above the deadband.
  const tolerance = Math.min(charging / 4, Math.max(deadbandW, charging * 0.1))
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
