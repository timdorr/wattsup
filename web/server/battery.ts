import { isFresh, maxGapMs } from '../app/freshness'

import type { Frame, Latest, Outage, Power, Schedule } from './db'

export interface GridCharge {
  startsAt: number
  marginHours: number | null
  projectedSoc: number
  expected?: 'yes' | 'no' | 'near'
  requiredChargeKwh?: number
}

export type Prediction = (
  | {
      state:
        | 'holding'
        | 'full'
        | 'reserve'
        | 'unavailable'
        | 'reached'
        | 'waiting'
        | 'calculating'
    }
  | {
      state: 'charging' | 'discharging'
      averagePowerKw: number
      remainingKwh: number
      hoursRemaining: number
      targetSoc: number
      overnight?: { endsAt: number; completionAt: number; late: boolean }
    }
) & { gridCharge?: GridCharge }

interface Conditions {
  now: number
  live: Latest['battery']
  windowMs: number
  outage: Outage | null
  schedule: Schedule
}

type Mode = 'idle' | 'discharge' | 'solar' | 'ac' | 'mixed' | 'unknown'

const hour = 3_600_000
const capacityKwh = 153.6
const minimumSoc = 20
const maximumSoc = 100
const deadbandW = 100
const minimumSessionMs = 30_000

function direction(watts: number) {
  return Math.abs(watts) <= deadbandW ? 0 : Math.sign(watts)
}

// Small differences around the deadband are noise.
function turned(from: number, to: number) {
  return direction(from) !== direction(to) && direction(to - from) !== 0
}

export function batteryMode({ battery, solar, home, grid }: Power): Mode {
  if (direction(battery) === 0) return 'idle'
  if (battery > 0) return 'discharge'

  // In Load First mode, the house gets priority over battery charging.
  const charging = -battery
  const exported = Math.max(0, -grid)
  const solarSurplus = Math.max(0, solar - home - exported)
  const gridSurplus = Math.max(0, grid - Math.max(0, home - solar))

  // Allow for meter skew (5% of load) and conversion losses (10% of charging power).
  const allowance = home * 0.05 + charging * 0.1
  const tolerance = Math.min(charging * 0.2, Math.max(deadbandW, allowance))
  const required = charging - tolerance
  if (solarSurplus >= required && grid <= tolerance) return 'solar'
  if (gridSurplus >= required && solarSurplus <= tolerance) return 'ac'

  const both = solarSurplus > tolerance && gridSurplus > tolerance
  return both && solarSurplus + gridSurplus >= required ? 'mixed' : 'unknown'
}

function session(frames: Frame[], mode: Mode, from: number, windowMs: number) {
  const end = frames[frames.length - 1].at
  // The default one-hour chart gives recent power a five-minute half-life.
  const decay = Math.LN2 / (windowMs / 12)
  const sign = mode === 'idle' ? 0 : mode === 'discharge' ? 1 : -1

  let total = { coveredMs: 0, energy: 0, weight: 0, averageW: 0, minSoc: 100, maxSoc: 0 }
  let steady: typeof total | undefined
  let pending: number[] = []
  let last = end
  let recent = 0
  let matching = 0

  function include(index: number) {
    const { at, battery } = frames[index]
    const step = at - frames[index - 1].at
    const elapsed = step > maxGapMs ? 5000 : step
    const weight = Math.exp((at - end) * decay) * -Math.expm1(-elapsed * decay)

    total.coveredMs += elapsed
    total.energy += battery * elapsed
    total.weight += weight
    total.averageW += (battery - total.averageW) * (weight / total.weight)
  }

  for (let i = frames.length - 1; i > 0; i--) {
    const { at, battery, soc } = frames[i]
    if (at <= from || last - at > maxGapMs) break

    const measured = batteryMode(frames[i])
    if (at >= end - minimumSessionMs && measured !== 'unknown') {
      recent++
      if (measured === mode) matching++
    }

    if (measured === mode) {
      // Include a pause or reversal only if the same mode resumes.
      for (const index of [...pending, i]) include(index)
      pending = []
      last = at
      total.minSoc = Math.min(total.minSoc, soc)
      total.maxSoc = Math.max(total.maxSoc, soc)
      continue
    }

    if (direction(battery) === sign) continue
    if (direction(battery) !== 0) {
      // Discard earlier cycles once the current run outlasts a full cycle.
      steady ??= { ...total }
      const cycle = total.coveredMs - steady.coveredMs
      if (cycle > 0 && steady.coveredMs >= minimumSessionMs && steady.coveredMs > cycle) {
        total = steady
        break
      }
    }
    pending.push(i)
  }

  const { coveredMs, energy, averageW } = total

  // A spike can reverse net energy even when most readings agree.
  const established =
    coveredMs >= minimumSessionMs &&
    matching >= (2 * recent) / 3 &&
    direction(averageW) === sign &&
    direction(energy / coveredMs) === sign

  return { established, averageW, socChange: total.maxSoc - total.minSoc }
}

function timeTo(targetSoc: number, soc: number, watts: number) {
  const averagePowerKw = watts / 1000
  const remainingKwh = (capacityKwh * Math.abs(targetSoc - soc)) / 100
  const hoursRemaining = remainingKwh / Math.abs(averagePowerKw)
  return { averagePowerKw, remainingKwh, hoursRemaining, targetSoc }
}

function project(estimate: Prediction, { at, soc }: Frame, startsAt: number, target?: number) {
  const charge: GridCharge = { startsAt, projectedSoc: soc, marginHours: null }
  if (estimate.state === 'discharging') {
    const hours = (startsAt - at) / hour
    const usedSoc = (100 * estimate.averagePowerKw * hours) / capacityKwh
    charge.projectedSoc = Math.max(minimumSoc, soc - usedSoc)
    charge.marginHours = estimate.hoursRemaining - hours
  } else if (target === undefined) return estimate

  if (target !== undefined) {
    const difference = target - charge.projectedSoc
    charge.expected = Math.abs(difference) <= 1 ? 'near' : difference > 0 ? 'yes' : 'no'
    charge.requiredChargeKwh = Math.max(0, (capacityKwh * difference) / 100)
  }

  return { ...estimate, gridCharge: charge }
}

export function predictBattery(frames: Frame[], conditions: Conditions): Prediction {
  const { now, live, windowMs, outage, schedule } = conditions
  const reading = frames.at(-1)
  if (!reading || !isFresh(reading, now, maxGapMs)) return { state: 'unavailable' }
  if (!live || turned(reading.battery, live.value)) return { state: 'unavailable' }

  const { at, soc, solar } = reading
  const mode = batteryMode(reading)

  if (mode === 'solar') {
    if (soc >= maximumSoc) return { state: 'full' }
    const { established, averageW } = session(frames, mode, 0, windowMs)
    if (!established) return { state: 'calculating' }
    return { state: 'charging', ...timeTo(maximumSoc, soc, averageW) }
  }

  const gridDown = outage?.end === null
  const overnight =
    !gridDown && schedule.state === 'ready' && schedule.permitted ? schedule : null

  if (overnight && overnight.startsAt <= now) {
    const { startsAt, endsAt, targetSoc } = overnight
    if (soc >= targetSoc) return { state: 'reached' }
    if (mode === 'idle' || mode === 'discharge') return { state: 'waiting' }
    if (mode === 'unknown') return { state: 'calculating' }

    const from = Math.max(startsAt, outage?.end ?? 0)
    const { established, averageW } = session(frames, mode, from, windowMs)
    if (!established) return { state: 'calculating' }

    const estimate = timeTo(targetSoc, soc, averageW)
    const completionAt = at + estimate.hoursRemaining * hour
    const late = completionAt > endsAt
    return { state: 'charging', ...estimate, overnight: { endsAt, completionAt, late } }
  }

  if (mode !== 'idle' && mode !== 'discharge') return { state: 'unavailable' }

  const from = mode === 'idle' ? at - 60_000 : gridDown ? outage.start : 0
  const { established, averageW, socChange } = session(frames, mode, from, windowMs)
  if (!established) return { state: 'unavailable' }

  let estimate: Prediction = { state: soc >= maximumSoc ? 'full' : 'holding' }
  if (mode === 'discharge') {
    estimate = { state: 'discharging', ...timeTo(minimumSoc, soc, averageW) }
  }
  if (soc <= minimumSoc) estimate = { state: 'reserve' }

  if (!overnight || (mode === 'idle' && socChange > 1)) return estimate

  // Further solar production could cover the projected shortfall.
  const target = solar <= deadbandW ? overnight.targetSoc : undefined
  return project(estimate, reading, overnight.startsAt, target)
}
