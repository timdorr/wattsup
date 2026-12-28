import { ranges, type RangeKey } from '../ranges'
import { timeZone } from '../time'

const hour = 3_600_000
const day = 24 * hour

const date = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' })
const zone = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })

// Days last 23 to 25 hours, so search for the first instant of this one.
function midnight(at: number) {
  const today = date.format(at)
  let left = at - 26 * hour
  let right = at

  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (date.format(middle) === today) right = middle
    else left = middle + 1
  }

  return right
}

function timeTicks(start: number, windowMs: number, showSeconds: boolean) {
  const showDate = windowMs >= 12 * hour
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    second: showSeconds ? '2-digit' : undefined,
    hour12: !showDate,
  })

  const times = Array.from({ length: 7 }, (_, index) => start + (windowMs * index) / 6)
  const labels = times.map((at) => clock.format(at).split(/\s/)[0])

  return times.map((at, index) => {
    const label = labels[index]
    // In autumn the same wall time can occur twice.
    const repeated = labels.indexOf(label) !== labels.lastIndexOf(label)
    const detail = repeated ? zone.format(at).split(' ')[1] : ''

    return { at, label, detail: showDate ? date.format(at) : detail }
  })
}

function dateTicks(boundaries: number[], windowMs: number) {
  const step = Math.round(windowMs / (7 * day))

  return boundaries
    .filter((_, index) => index % step === 0)
    .map((at) => ({ at, label: date.format(at), detail: '' }))
}

export function timeline(range: RangeKey, end: number) {
  const { windowMs, slotMs } = ranges[range]
  const start = end - windowMs

  const boundaries: number[] = []
  for (let at = midnight(end); at > start; at = midnight(at - 1)) boundaries.unshift(at)

  const showSeconds = windowMs < hour / 2
  const multiDay = windowMs >= 7 * day
  const ticks = multiDay
    ? dateTicks(boundaries, windowMs)
    : timeTicks(start, windowMs, showSeconds)
  const twoRows = ticks.some(({ detail }) => detail)

  // Percent from the left edge.
  const position = (at: number) => Math.max(0, Math.min(100, (100 * (at - start)) / windowMs))

  return { start, end, slotMs, ticks, boundaries, position, showSeconds, multiDay, twoRows }
}

export type Timeline = ReturnType<typeof timeline>
