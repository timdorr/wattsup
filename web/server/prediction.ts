import type {
  BatteryEnergy,
  BatteryPrediction,
  GridCharge,
  Reading,
  Snapshot,
} from '../app/model'

import { batteryMode } from './batteryMode'
import type { chargingWindow } from './chargingWindow'
import type { createHistory } from './history'
import type { Site } from './site'

const hour = 3_600_000
const unavailable = { state: 'unavailable' } as const

type Live = Pick<Snapshot, 'now' | 'reading' | 'grid' | 'staleMs' | 'overnight'> & {
  windowAt: ReturnType<typeof chargingWindow>
  session: ReturnType<typeof createHistory>['session']
}

function project(
  estimate: BatteryPrediction,
  reading: Reading,
  capacityKwh: number,
  startsAt: number,
  target?: number,
): BatteryPrediction {
  const hours = (startsAt - (reading.socAt ?? reading.at)) / hour
  if (hours <= 0 || reading.soc === null) return estimate

  const charge: GridCharge = { startsAt, projectedSoc: reading.soc, marginHours: null }
  if (estimate.state === 'discharging') {
    const usedSoc = (100 * estimate.averagePowerKw * hours) / capacityKwh
    charge.projectedSoc = Math.max(estimate.targetSoc, reading.soc - usedSoc)
    charge.marginHours = estimate.hoursRemaining - hours
  } else if (target === undefined) {
    return estimate
  }

  if (target !== undefined) {
    // SOC is reported in whole percentages. Keep the energy unrounded.
    const difference = target - charge.projectedSoc
    charge.expected = Math.abs(difference) <= 1 ? 'near' : difference > 0 ? 'yes' : 'no'
    charge.requiredChargeKwh = Math.max(0, (capacityKwh * difference) / 100)
  }

  return { ...estimate, gridCharge: charge }
}

export function predictBattery(
  battery: Site['battery'],
  soc: number | null,
  energy: Pick<BatteryEnergy, 'weightedPowerW' | 'coveredMs'>,
  windowMs: number,
  live?: Live,
): BatteryPrediction {
  const { capacityKwh, minimumSoc, maximumSoc, deadbandW, gridCharging } = battery
  const { coveredMs, weightedPowerW } = energy

  if (!capacityKwh || capacityKwh < 0 || !Number.isFinite(capacityKwh)) return unavailable
  if (soc === null || !Number.isFinite(soc) || soc < 0 || soc > 100) return unavailable
  if (!coveredMs || coveredMs < windowMs * 0.9 || coveredMs > windowMs) return unavailable

  const estimate = (watts: number, limit = maximumSoc): BatteryPrediction => {
    if (!Number.isFinite(watts)) return unavailable
    if (soc >= limit && watts <= deadbandW) return { state: 'full' }
    if (soc <= minimumSoc && watts >= -deadbandW) return { state: 'reserve' }
    if (Math.abs(watts) <= deadbandW) return { state: 'holding' }

    const charging = watts < 0
    const targetSoc = charging ? limit : minimumSoc
    const remainingKwh = (capacityKwh * Math.abs(targetSoc - soc)) / 100
    const averagePowerKw = watts / 1000
    const hoursRemaining = remainingKwh / Math.abs(averagePowerKw)
    if (!Number.isFinite(hoursRemaining)) return unavailable

    return {
      state: charging ? 'charging' : 'discharging',
      averagePowerKw,
      remainingKwh,
      hoursRemaining,
      targetSoc,
    }
  }

  if (!live) return estimate(weightedPowerW)
  const { reading, now, staleMs, overnight, grid, session, windowAt } = live

  // Static schedules use the rolling estimate, gated by the current direction.
  if (!overnight && !gridCharging?.tou) {
    const result = estimate(weightedPowerW)
    if (!gridCharging || !reading || (reading.battery ?? 0) <= 0) return result

    const window = windowAt(now, {
      startMinute: gridCharging.startHour * 60,
      endMinute: gridCharging.endHour * 60,
    })
    if (!window || window.active) return result
    return project(result, reading, capacityKwh, window.startsAt)
  }

  if (!reading || reading.battery === null) return unavailable
  if (now - (reading.batteryAt ?? reading.at) > staleMs) return unavailable

  const mode = batteryMode(reading, deadbandW)
  if (mode === 'solar') {
    if (soc >= maximumSoc) return { state: 'full' }
    const rate = session(0, reading.at, windowMs, mode, deadbandW)
    return rate.established ? estimate(rate.weightedPowerW) : { state: 'calculating' }
  }

  const online =
    grid.state === 'up' &&
    reading.grid !== null &&
    now - (reading.gridAt ?? reading.at) <= staleMs
  const permitted =
    online && overnight?.state === 'ready' && overnight.permitted && overnight.expiresAt > now
  const window = permitted ? windowAt(now, overnight) : null

  if (permitted && window?.active) {
    if (soc >= overnight.targetSoc) return { state: 'reached' }
    if (mode === 'idle' || mode === 'discharge') return { state: 'waiting' }
    if (mode === 'unknown') return { state: 'calculating' }

    const start = Math.max(window.startsAt, grid.outages.at(-1)?.end ?? 0)
    const rate = session(start, reading.at, windowMs, mode, deadbandW)
    if (!rate.established) return { state: 'calculating' }

    const result = estimate(rate.weightedPowerW, overnight.targetSoc)
    if (result.state !== 'charging') return result

    const completionAt = (reading.socAt ?? reading.at) + result.hoursRemaining * hour
    const { endsAt } = window
    return { ...result, overnight: { endsAt, completionAt, late: completionAt > endsAt } }
  }

  if (mode !== 'idle' && mode !== 'discharge') return unavailable
  const from = mode === 'idle' ? reading.at - 60_000 : (grid.since ?? 0)
  const rate = session(from, reading.at, windowMs, mode, deadbandW)
  if (!rate.established) return unavailable

  const result = estimate(rate.weightedPowerW)
  if (!permitted || !window) return result

  // Net discharge gives a reserve margin even with PV. Estimate the initial
  // grid charge only when generation has subsided.
  if (mode === 'idle' && rate.maxSoc - rate.minSoc > 1) return result
  const lowSolar = reading.solar !== null && reading.solar <= deadbandW
  const target = lowSolar ? overnight.targetSoc : undefined
  return project(result, reading, capacityKwh, window.startsAt, target)
}
