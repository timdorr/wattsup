import type { BatteryPrediction, ChargingSchedule, GridCharge, Reading } from '../app/model'

const minute = 60_000
const hour = 60 * minute

type Schedule = Pick<ChargingSchedule, 'startMinute' | 'endMinute'>

type Window =
  | { active: true; startsAt: number; endsAt: number }
  | { active: false; startsAt: number; previousEnd: number }

export function chargingWindow(timeZone: string) {
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })

  let cached: (Schedule & { from: number; until: number; window: Window }) | undefined

  return (now: number, { startMinute, endMinute }: Schedule): Window | null => {
    if (
      cached &&
      cached.startMinute === startMinute &&
      cached.endMinute === endMinute &&
      now >= cached.from &&
      now < cached.until
    ) {
      return cached.window
    }

    function active(at: number) {
      const time = clock.format(at)
      const local = Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
      if (startMinute < endMinute) return local >= startMinute && local < endMinute
      return local >= startMinute || local < endMinute
    }

    // Walk elapsed minutes only at a transition or schedule change. This also
    // handles a missing or repeated local hour and a one-minute charging period.
    const from = Math.floor(now / minute) * minute
    const inside = active(from)

    function boundary(step: number) {
      // A spring clock change can skip an entire short window.
      for (let i = 1; i <= 50 * 60; i++) {
        const at = from + step * i
        if (active(at) !== inside) return step > 0 ? at : at + minute
      }

      return null
    }

    const until = boundary(minute)
    const since = boundary(-minute)
    if (until === null || since === null) return null

    const window: Window = inside
      ? { active: true, startsAt: since, endsAt: until }
      : { active: false, startsAt: until, previousEnd: since }
    cached = { startMinute, endMinute, from, until, window }
    return window
  }
}

function topUp(projectedSoc: number, targetSoc: number, capacityKwh: number) {
  const difference = targetSoc - projectedSoc
  const requiredChargeKwh = Math.max(0, (capacityKwh * difference) / 100)

  // SOC is reported to the nearest percent. Keep the energy calculation
  // unrounded while treating a one-point difference as inconclusive.
  const expected: GridCharge['expected'] =
    Math.abs(difference) <= 1 ? 'near' : difference > 0 ? 'yes' : 'no'
  return { expected, requiredChargeKwh }
}

export function compareWithWindow(
  prediction: BatteryPrediction,
  reading: Reading,
  startsAt: number,
  capacityKwh: number,
  targetSoc?: number,
): BatteryPrediction {
  const measuredAt = reading.socAt ?? reading.at
  if (reading.soc === null || startsAt <= measuredAt) return prediction

  let projectedSoc = reading.soc
  let marginHours = null
  if (prediction.state === 'discharging') {
    if (reading.battery === null || reading.battery <= 0) return prediction

    const { hoursRemaining, targetSoc: reserve } = prediction
    marginHours = hoursRemaining - (startsAt - measuredAt) / hour

    // The reserve floor limits discharge, but the margin can still be negative.
    const fractionLeft = marginHours > 0 ? marginHours / hoursRemaining : 0
    projectedSoc = reserve + (reading.soc - reserve) * fractionLeft
  } else if (
    targetSoc === undefined ||
    !['holding', 'full', 'reserve'].includes(prediction.state)
  ) {
    return prediction
  }

  const charge = targetSoc === undefined ? {} : topUp(projectedSoc, targetSoc, capacityKwh)
  return { ...prediction, gridCharge: { startsAt, marginHours, projectedSoc, ...charge } }
}
