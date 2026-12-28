import { timeZone } from '../time'

export const clock = new Intl.DateTimeFormat('en-US', { timeZone, timeStyle: 'short' })

export function shortTime(at: number) {
  return clock.format(at).replace(':00', '')
}
