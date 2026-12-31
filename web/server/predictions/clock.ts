import { timeZone } from '../../app/time'

export const minute = 60_000
export const hour = 60 * minute
const date = new Intl.DateTimeFormat('sv-SE', {
  timeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const hours = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: 'numeric' })

export const localDay = (at: number) => date.format(at)

export function addDays(day: string, n: number) {
  return new Date(Date.parse(day) + n * 24 * hour).toISOString().slice(0, 10)
}

// Offset changes in Eastern time happen before local noon. Construct each
// 23:00 independently so a delivery day can contain 23 or 25 elapsed hours.
export function evening(day: string) {
  const noon = Date.parse(day + 'T12:00:00Z')
  return noon + (23 - Number(hours.format(noon))) * hour
}

const cache = new Map<number, { slots: number[]; end: number; day: string }>()

export function clock(start: number) {
  const cached = cache.get(start)
  if (cached) return cached

  const eveningDay = localDay(start)
  if (evening(eveningDay) !== start) throw new Error('Expected a 23:00 Eastern start')
  const day = addDays(eveningDay, 1)
  const end = evening(day)
  const slots: number[] = []
  for (let time = start; time < end; time += hour) {
    const offset = Number(hours.format(time)) * 12
    for (let i = 0; i < 12; i++) slots.push(offset + i)
  }

  if (cache.size >= 512) cache.clear()
  const result = { day, end, slots }
  cache.set(start, result)
  return result
}

export function nextEvening(at: number) {
  const today = evening(localDay(at))
  return at < today ? today : clock(today).end
}
