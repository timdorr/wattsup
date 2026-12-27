import type { BatteryEnergy, BatteryPrediction, Reading, Snapshot } from '../app/model'

import { chargingWindow, compareWithWindow } from './chargingWindow'
import type { createHistory } from './history'
import type { Site } from './site'

const minimumCoverage = 0.9
const minimumSessionMs = 30_000
const hour = 3_600_000

function moving(
  capacityKwh: number,
  soc: number,
  averageW: number,
  targetSoc: number,
): BatteryPrediction {
  const remainingKwh = (capacityKwh * Math.abs(targetSoc - soc)) / 100
  const averagePowerKw = averageW / 1000
  const hoursRemaining = remainingKwh / Math.abs(averagePowerKw)
  if (!Number.isFinite(hoursRemaining)) return { state: 'unavailable' }

  return {
    state: averageW < 0 ? 'charging' : 'discharging',
    averagePowerKw,
    remainingKwh,
    hoursRemaining,
    targetSoc,
  }
}

export function predictBattery(
  battery: Site['battery'],
  soc: number | null,
  { weightedPowerW: averageW, coveredMs }: Pick<BatteryEnergy, 'weightedPowerW' | 'coveredMs'>,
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

  if (!Number.isFinite(averageW)) return { state: 'unavailable' }

  if (soc >= maximumSoc && averageW <= deadbandW) return { state: 'full' }
  if (soc <= minimumSoc && averageW >= -deadbandW) return { state: 'reserve' }
  if (Math.abs(averageW) <= deadbandW) return { state: 'holding' }

  return moving(capacityKwh, soc, averageW, averageW < 0 ? maximumSoc : minimumSoc)
}

type Inputs = Pick<Snapshot, 'now' | 'reading' | 'grid' | 'staleMs' | 'overnight'> & {
  batteryEnergy: BatteryEnergy
  windowMs: number
  soc: number | null
}

type Session = ReturnType<typeof createHistory>['session']

export function createPredictor(timeZone: string, battery: Site['battery'], session: Session) {
  const { capacityKwh, deadbandW, gridCharging } = battery
  const windowAt = chargingWindow(timeZone)

  // The period flag alone cannot identify the source of a charge. At
  // sunrise allow PV to carry the battery even if the home imports power.
  function solarCharging({ battery, solar, grid, home }: Reading) {
    if (battery === null || battery >= -deadbandW) return false
    if (solar === null) return null

    return (
      solar > deadbandW &&
      solar + deadbandW >= -battery &&
      ((grid !== null && grid <= (home ?? 0) + deadbandW) ||
        (home !== null && solar - home >= -battery - deadbandW))
    )
  }

  function gridChargingNow(row: Reading) {
    if (row.battery === null || row.battery >= -deadbandW) return false
    if (row.grid === null || row.solar === null) return null

    return row.grid > 0 && !solarCharging(row)
  }

  return (input: Inputs): BatteryPrediction | null => {
    if (!capacityKwh) return null

    const { now, reading, grid, staleMs, overnight, batteryEnergy, windowMs, soc } = input
    let normal = predictBattery(battery, soc, batteryEnergy, windowMs)
    if (!overnight) {
      if (!gridCharging || !reading) return normal

      const window = windowAt(now, {
        startMinute: gridCharging.startHour * 60,
        endMinute: gridCharging.endHour * 60,
      })
      return window && !window.active
        ? compareWithWindow(normal, reading, window.startsAt, capacityKwh)
        : normal
    }

    if (
      soc === null ||
      !reading ||
      reading.battery === null ||
      now - (reading.batteryAt ?? reading.at) > staleMs
    ) {
      return { state: 'unavailable' }
    }

    const power = reading.battery
    const online =
      grid.state === 'up' &&
      reading.grid !== null &&
      now - (reading.gridAt ?? reading.at) <= staleMs
    const fresh = overnight.state === 'ready' && overnight.expiresAt > now
    const window = fresh ? windowAt(now, overnight) : null
    const permitted = fresh && overnight.permitted && online

    if (solarCharging(reading)) {
      // The selected average can still contain overnight AC power or a
      // preceding discharge. Only use the solar run during that transition.
      const overlaps = window && (window.active || window.previousEnd > now - windowMs)
      if (!overlaps && (normal.state === 'charging' || normal.state === 'unavailable')) {
        return normal
      }
      if (soc >= battery.maximumSoc) return { state: 'full' }

      const rate = session(0, reading.at, windowMs, solarCharging)
      if (rate.coveredMs < minimumSessionMs) return { state: 'calculating' }

      return moving(capacityKwh, soc, rate.weightedPowerW, battery.maximumSoc)
    }

    if (permitted && window?.active) {
      const { startsAt, endsAt } = window
      if (soc >= overnight.targetSoc) return { state: 'reached' }
      if (power >= -deadbandW) return { state: 'waiting' }
      if (!gridChargingNow(reading)) return { state: 'calculating' }

      // Never blend a preceding discharge into an AC rate. A target change
      // reuses the measured session as long as charging has continued.
      const rate = session(startsAt, reading.at, windowMs, gridChargingNow)
      if (rate.coveredMs < minimumSessionMs) return { state: 'calculating' }

      const estimate = moving(capacityKwh, soc, rate.weightedPowerW, overnight.targetSoc)
      if (estimate.state !== 'charging') return { state: 'unavailable' }

      const completionAt = (reading.socAt ?? reading.at) + estimate.hoursRemaining * hour
      return { ...estimate, overnight: { endsAt, completionAt, late: completionAt > endsAt } }
    }

    // No confirmed AC target or clear solar charge. Never substitute full
    // or show an old discharge estimate while the battery is charging.
    if (power < -deadbandW) return { state: 'unavailable' }

    // On grid loss or just after the window ends, a prior charge can still
    // dominate the historical rate. Require a measured run in the new direction.
    if (normal.state === 'charging') {
      if (power <= deadbandW) return { state: 'unavailable' }
      if (soc <= battery.minimumSoc) return { state: 'reserve' }

      const rate = session(
        grid.since ?? 0,
        reading.at,
        windowMs,
        (row) => row.battery !== null && row.battery > deadbandW,
      )
      if (rate.coveredMs < minimumSessionMs) return { state: 'unavailable' }

      normal = moving(capacityKwh, soc, rate.weightedPowerW, battery.minimumSoc)
    }

    if (!permitted || !window || window.active) return normal

    // Project measured net discharge even while PV supplies some of the load.
    // Save the initial grid top-up estimate for when generation has subsided.
    if (reading.solar === null || reading.solar > deadbandW) {
      return compareWithWindow(normal, reading, window.startsAt, capacityKwh)
    }

    // A weighted average near zero can also be a brief change of direction.
    // Project a flat line only after observing steady power and SOC.
    if (normal.state !== 'discharging') {
      if (normal.state === 'unavailable' || Math.abs(power) > deadbandW) return normal

      const idle = session(reading.at - 60_000, reading.at, windowMs, (row) => {
        if (row.soc === null || row.battery === null) return null
        return Math.abs(row.soc - soc) <= 1 && Math.abs(row.battery) <= deadbandW
      })
      if (idle.coveredMs < minimumSessionMs) return normal
    }

    return compareWithWindow(normal, reading, window.startsAt, capacityKwh, overnight.targetSoc)
  }
}
