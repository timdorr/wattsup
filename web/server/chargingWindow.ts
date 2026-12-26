import type { BatteryPrediction, Reading } from '../model.ts'
import type { Site } from './site.ts'

const hour = 3_600_000

export function chargingWindow(timeZone: string, schedule: Site['battery']['gridCharging']) {
  if (!schedule) return () => null

  const { startHour, endHour } = schedule
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  })

  function active(at: number) {
    const local = Number(clock.format(at))
    if (startHour < endHour) return local >= startHour && local < endHour
    return local >= startHour || local < endHour
  }

  let nextStart = -Infinity
  return (now: number) => {
    if (active(now)) return null
    if (nextStart > now) return nextStart

    // Search in elapsed time so a clock change between now and the tariff
    // boundary cannot shift the estimate. All viewers share the next start.
    let before = now
    for (let after = now + hour / 2; after <= now + 26 * hour; after += hour / 2) {
      if (!active(after)) {
        before = after
        continue
      }

      while (after - before > 1) {
        const middle = Math.floor((before + after) / 2)
        if (active(middle)) after = middle
        else before = middle
      }

      nextStart = after
      return nextStart
    }

    return null
  }
}

export function compareWithWindow(
  prediction: BatteryPrediction,
  reading: Reading | null,
  startsAt: number | null,
): BatteryPrediction {
  // Current direction gates this comparison only. Never replace the historical rate.
  if (prediction.state !== 'discharging' || startsAt === null) return prediction
  if (reading?.soc == null || reading.battery === null || reading.battery <= 0) {
    return prediction
  }

  const measuredAt = reading.socAt ?? reading.at
  if (startsAt <= measuredAt) return prediction

  const { hoursRemaining, targetSoc } = prediction
  const marginHours = hoursRemaining - (startsAt - measuredAt) / hour

  // At the same discharge rate, usable charge and runtime fall in proportion.
  // Assume discharge stops at reserve. The time margin can still be negative.
  const fractionLeft = marginHours > 0 ? marginHours / hoursRemaining : 0
  const projectedSoc = targetSoc + (reading.soc - targetSoc) * fractionLeft

  return { ...prediction, gridCharge: { startsAt, marginHours, projectedSoc } }
}
