import { rangeSpec, type RangeKey } from '../ranges'
import { midnight } from '../time'

const hour = 3_600_000
const day = 24 * hour

function timeTicks(start: number, windowMs: number, timeZone: string, showSeconds: boolean) {
  const showDate = windowMs >= 12 * hour
  const date = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' })
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    second: showSeconds ? '2-digit' : undefined,
    hour12: !showDate,
  })

  const ticks = Array.from({ length: 7 }, (_, i) => {
    const at = start + (windowMs * i) / 6
    return {
      at,
      label: clock.format(at).split(/\s/)[0],
      detail: showDate ? date.format(at) : '',
    }
  })

  // During the autumn clock change the same wall time can occur twice.
  const zone = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })
  for (const tick of ticks) {
    if (showDate || !ticks.some((other) => other !== tick && other.label === tick.label))
      continue

    const parts = zone.formatToParts(tick.at)
    tick.detail = parts.find((part) => part.type === 'timeZoneName')?.value ?? ''
  }

  return ticks
}

function dateTicks(boundaries: number[], windowMs: number, timeZone: string) {
  const date = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' })
  const step = Math.round(windowMs / (day * 7))

  return boundaries
    .filter((_, index) => index % step === 0)
    .map((at) => ({ at, label: date.format(at), detail: '' }))
}

export function timeline(range: RangeKey, end: number, timeZone: string) {
  const { windowMs, bucketMs } = rangeSpec(range)
  const start = end - windowMs

  // Step back by civil days. Subtracting a fixed 24 hours can move a
  // boundary an hour away from midnight on either side of a DST change.
  const boundaries = []
  for (let at = midnight(end, timeZone); at > start; at = midnight(at - 1, timeZone)) {
    boundaries.unshift(at)
  }

  // Six equal steps span 50 or 150 seconds on the shortest charts.
  const showSeconds = windowMs < hour / 2
  const multiDay = windowMs >= 7 * day
  const ticks = multiDay
    ? dateTicks(boundaries, windowMs, timeZone)
    : timeTicks(start, windowMs, timeZone, showSeconds)
  const position = (at: number) => Math.max(0, Math.min(1, (at - start) / windowMs))

  const twoRows = ticks.some((tick) => tick.detail)
  return { ticks, boundaries, position, bucketMs, start, end, multiDay, twoRows, showSeconds }
}

export type Timeline = ReturnType<typeof timeline>
