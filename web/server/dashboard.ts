import { setTimeout } from 'node:timers/promises'

import { currentSchedule, isFresh, ongoing } from '../app/freshness'
import { predictionRange, ranges, slotOf, tailMs, type RangeKey } from '../app/ranges'

import { predictBattery, type Prediction } from './battery'
import * as db from './db'

export interface Live {
  now: number
  latest: db.Latest
  outages: db.Outage[]
  schedule: db.Schedule
  prediction: Prediction
  today: ReturnType<typeof totals>
  tail: db.Point[]
}

export interface Chart {
  now: number
  points: db.Point[]
  today: db.TodaySlot[]
}

const [lat = '', lon = '', zoom = ''] = process.env.MAP_CENTER?.split(',') ?? []

export const weatherUrl = `https://embed.windy.com/embed.html?${new URLSearchParams({
  type: 'map',
  location: 'coordinates',
  metricRain: 'default',
  metricTemp: 'default',
  metricWind: 'default',
  zoom,
  overlay: 'satellite',
  level: 'surface',
  lat,
  lon,
})}`

// A stalled connection can keep the client from receiving a Postgres timeout.
async function silence(): Promise<never> {
  await setTimeout(8000, undefined, { ref: false })
  throw new Error('Postgres is not answering')
}

function cached<Key, Value>(ttl: number, load: (key: Key) => Promise<Value>) {
  const entries = new Map<Key, { value: Promise<Value>; expires: number }>()

  return (key: Key, refresh = false) => {
    const known = entries.get(key)
    if (!refresh && known && Date.now() < known.expires) return known.value

    // Share the pending query and start the TTL when it succeeds.
    const entry = { value: Promise.race([load(key), silence()]), expires: Infinity }
    entries.set(key, entry)
    entry.value.then(
      () => (entry.expires = Date.now() + ttl),
      () => entries.delete(key),
    )
    return entry.value
  }
}

function pointsSince(range: RangeKey, age: number) {
  const { slotMs } = ranges[range]
  return db.points(slotMs, Math.floor((Date.now() - age) / slotMs) * slotMs)
}

export const latest = cached<void, db.Latest>(1000, db.latest)
export const outages = cached<void, db.Outage[]>(5000, db.outages)
const today = cached<void, db.TodaySlot[]>(5000, db.today)
export const schedule = cached<void, db.Schedule>(10_000, db.schedule)
const frames = cached(1000, (range: RangeKey) =>
  db.points(5000, Date.now() - ranges[range].windowMs),
)
const tail = cached(1000, (range: RangeKey) => pointsSince(range, tailMs))

function totals(slots: db.TodaySlot[]) {
  const energy = { solar: 0, home: 0, imported: 0, exported: 0 }

  for (const slot of slots) {
    for (const key of ['solar', 'home', 'imported', 'exported'] as const) {
      energy[key] += (slot[key] * slot.hours) / 1000
    }
  }

  return energy
}

// Use live readings only until the slot has its first five-second average.
function tip(points: db.Point[], slotMs: number, newest: db.Latest, now: number) {
  const { solar, home, battery, grid, soc } = newest
  if (!solar || !home || !battery || !grid || !soc) return []
  if (![solar, home, battery, grid, soc].every((sample) => isFresh(sample, now))) return []

  const at = Math.max(solar.at, home.at, battery.at, grid.at)
  const last = points.at(-1)
  if (last && slotOf(at, slotMs) <= slotOf(last.at, slotMs)) return []

  return [
    {
      at,
      solar: solar.value,
      home: home.value,
      battery: battery.value,
      grid: grid.value,
      soc: soc.value,
    },
  ]
}

export async function live(range: RangeKey): Promise<Live> {
  const recent = predictionRange(range)
  const [newest, down, settings, slots, history, points] = await Promise.all([
    latest(),
    outages(),
    schedule(),
    today(),
    frames(recent),
    tail(range),
  ])

  const now = Date.now()
  const overnight = currentSchedule(settings, now)
  const { windowMs, slotMs } = ranges[range]

  return {
    now,
    latest: newest,
    outages: down.filter(({ end }) => end === null || end > now - windowMs),
    schedule: overnight,
    prediction: predictBattery(history, {
      now,
      live: newest.battery,
      windowMs: ranges[recent].windowMs,
      outage: down.at(-1) ?? null,
      schedule: overnight,
    }),
    today: totals(slots),
    tail: [...points, ...tip(points, slotMs, newest, now)],
  }
}

export const chart = cached(30_000, async (range: RangeKey): Promise<Chart> => {
  const now = Date.now()
  const [points, slots] = await Promise.all([
    pointsSince(range, ranges[range].windowMs),
    today(),
  ])
  return { now, points: [...points], today: [...slots] }
})

let known: { latest: db.Latest; outage: db.Outage | null } | null = null

export async function status() {
  try {
    const [newest, down] = await Promise.all([latest(), outages()])
    known = { latest: newest, outage: ongoing(down) }
  } catch (error) {
    console.error(error)
  }

  return known
}
