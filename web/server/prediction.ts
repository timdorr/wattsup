import type { BatteryEnergy, BatteryPrediction, Reading, Snapshot } from '../app/model'

import { batteryMode, type BatteryMode } from './batteryMode'
import { chargingWindow, compareWithWindow } from './chargingWindow'
import type { createHistory } from './history'
import type { Site } from './site'

const hour = 3_600_000

function validSoc(soc: number | null): soc is number {
  return soc !== null && Number.isFinite(soc) && soc >= 0 && soc <= 100
}

function hasCoverage(coveredMs: number, windowMs: number) {
  return coveredMs > 0 && coveredMs <= windowMs && coveredMs >= 0.9 * windowMs
}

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
  if (!validSoc(soc) || !hasCoverage(coveredMs, windowMs) || !Number.isFinite(averageW)) {
    return { state: 'unavailable' }
  }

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

function chargingEstimate(
  capacityKwh: number,
  soc: number,
  socAt: number,
  targetSoc: number,
  rate: ReturnType<Session>,
  endsAt?: number,
): BatteryPrediction {
  if (!rate.established) return { state: 'calculating' }

  const estimate = moving(capacityKwh, soc, rate.weightedPowerW, targetSoc)
  if (endsAt === undefined || estimate.state !== 'charging') return estimate

  const completionAt = socAt + estimate.hoursRemaining * hour
  return { ...estimate, overnight: { endsAt, completionAt, late: completionAt > endsAt } }
}

export function createPredictor(timeZone: string, battery: Site['battery'], session: Session) {
  const { capacityKwh, minimumSoc, maximumSoc, deadbandW, gridCharging } = battery
  const windowAt = chargingWindow(timeZone)

  function inMode(mode: BatteryMode) {
    return (row: Reading) => {
      const measured = batteryMode(row, deadbandW)
      if (measured === 'unknown' || (mode === 'idle' && row.soc === null)) return null
      return measured === mode
    }
  }

  const samples = {
    solar: inMode('solar'),
    ac: inMode('ac'),
    mixed: inMode('mixed'),
    discharge: inMode('discharge'),
    idle: inMode('idle'),
  }

  return (input: Inputs): BatteryPrediction | null => {
    if (!capacityKwh) return null

    const { now, reading, grid, staleMs, overnight, batteryEnergy, windowMs, soc } = input

    // Sites without readback retain their original rolling estimate and
    // positive-power check for the static charging window.
    if (!overnight && !gridCharging?.tou) {
      const normal = predictBattery(battery, soc, batteryEnergy, windowMs)
      if (!gridCharging || !reading || (reading.battery ?? 0) <= 0) return normal

      const window = windowAt(now, {
        startMinute: gridCharging.startHour * 60,
        endMinute: gridCharging.endHour * 60,
      })
      return window && !window.active
        ? compareWithWindow(normal, reading, window.startsAt, capacityKwh)
        : normal
    }

    if (
      !validSoc(soc) ||
      !reading ||
      reading.battery === null ||
      now - (reading.batteryAt ?? reading.at) > staleMs ||
      !hasCoverage(batteryEnergy.coveredMs, windowMs)
    ) {
      return { state: 'unavailable' }
    }

    // A source or direction change bounds the measured rate for the entire
    // prediction range, including after the rolling average crosses zero.
    const mode = batteryMode(reading, deadbandW)
    const socAt = reading.socAt ?? reading.at
    if (mode === 'solar') {
      if (soc >= maximumSoc) return { state: 'full' }
      const rate = session(0, reading.at, windowMs, samples.solar, deadbandW)
      return chargingEstimate(capacityKwh, soc, socAt, maximumSoc, rate)
    }

    const online =
      grid.state === 'up' &&
      reading.grid !== null &&
      now - (reading.gridAt ?? reading.at) <= staleMs
    const schedule =
      online && overnight?.state === 'ready' && overnight.expiresAt > now && overnight.permitted
        ? overnight
        : null
    const window = schedule && windowAt(now, schedule)

    if (schedule && window?.active) {
      if (soc >= schedule.targetSoc) return { state: 'reached' }
      if (mode === 'idle' || mode === 'discharge') return { state: 'waiting' }
      if (mode === 'unknown') return { state: 'calculating' }

      // Both pure AC and mixed charging depend on the grid. Neither proves
      // there will be enough solar power to continue past the AC target.
      const start = Math.max(window.startsAt, grid.outages.at(-1)?.end ?? 0)
      const rate = session(start, reading.at, windowMs, samples[mode], deadbandW)
      return chargingEstimate(capacityKwh, soc, socAt, schedule.targetSoc, rate, window.endsAt)
    }

    if (mode !== 'idle' && mode !== 'discharge') return { state: 'unavailable' }

    const idle = mode === 'idle'
    const from = idle ? reading.at - 60_000 : (grid.since ?? 0)
    const rate = session(from, reading.at, windowMs, samples[mode], deadbandW)
    if (!rate.established) return { state: 'unavailable' }

    let estimate: BatteryPrediction
    if (soc <= minimumSoc) estimate = { state: 'reserve' }
    else if (idle) estimate = { state: soc >= maximumSoc ? 'full' : 'holding' }
    else estimate = moving(capacityKwh, soc, rate.weightedPowerW, minimumSoc)

    if (!schedule || !window) return estimate

    // Project measured discharge even with PV generation, but wait for
    // generation to subside before estimating an initial grid top-up.
    const lowSolar = reading.solar !== null && reading.solar <= deadbandW
    if (idle && (!lowSolar || rate.maxSoc - rate.minSoc > 1)) return estimate

    return compareWithWindow(
      estimate,
      reading,
      window.startsAt,
      capacityKwh,
      lowSolar ? schedule.targetSoc : undefined,
    )
  }
}
