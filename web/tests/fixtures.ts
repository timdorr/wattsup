import type { Latest, Outage, Point, Schedule, TodaySlot } from '../server/db'

const values = { solar: 18_400, home: 6200, battery: -10_000, grid: -2200, soc: 78 }

export const house = { ...values, offline: false }

function recent(count: number): Point[] {
  const end = Math.floor(Date.now() / 5000) * 5000
  return Array.from({ length: count }, (_, index) => ({
    ...values,
    at: end - 5000 * (count - 1 - index),
  }))
}

export async function latest(): Promise<Latest> {
  if (house.offline) throw new Error('Database offline')

  const at = Date.now() - 500
  return {
    solar: { value: house.solar, at },
    home: { value: house.home, at },
    battery: { value: house.battery, at },
    grid: { value: house.grid, at },
    soc: { value: house.soc, at },
  }
}

export async function points(): Promise<Point[]> {
  return recent(720)
}

export async function today(): Promise<TodaySlot[]> {
  return []
}

export async function outages(): Promise<Outage[]> {
  return []
}

export async function schedule(): Promise<Schedule> {
  return {
    state: 'ready',
    observedAt: Date.now(),
    targetSoc: 85,
    permitted: true,
    startsAt: Date.parse('2030-01-15T23:15:00-05:00'),
    endsAt: Date.parse('2030-01-16T07:00:00-05:00'),
  }
}
