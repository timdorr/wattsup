const hour = 3_600_000

export function midnight(now: number, timeZone: string) {
  const date = new Intl.DateTimeFormat('en', { dateStyle: 'short', timeZone })
  const today = date.format(now)

  // Search for the first instant of this civil day. The offset at noon may
  // differ from that at midnight, and the previous day can be 23 or 25 hours.
  let left = now - 26 * hour
  let right = now

  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (date.format(middle) === today) right = middle
    else left = middle + 1
  }

  return right
}
