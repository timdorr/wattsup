import type { BatteryEnergy, BatteryPrediction } from '../model.ts'

import type { Site } from './site.ts'

const minimumCoverage = 0.9

export function predictBattery(
  battery: Site['battery'],
  soc: number | null,
  { wattHours, coveredMs }: BatteryEnergy,
  windowMs: number,
): BatteryPrediction {
  const { capacityKwh, minimumSoc, maximumSoc, deadbandW } = battery
  if (!capacityKwh || capacityKwh < 0 || !Number.isFinite(capacityKwh)) {
    return { state: 'unavailable' }
  }
  if (soc === null || !Number.isFinite(soc) || soc < 0 || soc > 100) {
    return { state: 'unavailable' }
  }

  if (coveredMs < minimumCoverage * windowMs || coveredMs > windowMs || coveredMs <= 0) {
    return { state: 'unavailable' }
  }

  // Missing time contributes neither energy nor duration. Real idle time
  // remains in the denominator and opposing flows cancel in wattHours.
  const averageW = wattHours / (coveredMs / 3_600_000)
  if (!Number.isFinite(averageW)) return { state: 'unavailable' }

  if (soc >= maximumSoc && averageW <= deadbandW) return { state: 'full' }
  if (soc <= minimumSoc && averageW >= -deadbandW) return { state: 'reserve' }
  if (Math.abs(averageW) <= deadbandW) return { state: 'holding' }

  const charging = averageW < 0
  const targetSoc = charging ? maximumSoc : minimumSoc
  const remainingKwh = (capacityKwh * Math.abs(targetSoc - soc)) / 100
  const averagePowerKw = averageW / 1000
  const hoursRemaining = remainingKwh / Math.abs(averagePowerKw)
  if (!Number.isFinite(hoursRemaining)) return { state: 'unavailable' }

  return {
    state: charging ? 'charging' : 'discharging',
    averagePowerKw,
    remainingKwh,
    hoursRemaining,
    targetSoc,
  }
}
