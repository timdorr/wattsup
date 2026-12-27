import type { RangeKey } from './ranges'
import type { Thresholds } from './thresholds'

// All internal timestamps are Unix milliseconds. Positive flows supply the home.
export interface Values {
  solar: number | null
  home: number | null
  battery: number | null
  grid: number | null
  soc: number | null
}

export const powerChannels = ['solar', 'home', 'battery', 'grid'] as const

export type PowerChannel = (typeof powerChannels)[number]

export type RecentPower = Partial<Record<PowerChannel, { at: number; watts: number }>>

export interface Reading extends Values {
  at: number
  solarAt?: number | null
  homeAt?: number | null
  batteryAt?: number | null
  gridAt?: number | null
  socAt?: number | null
}

export interface Bucket extends Values {
  at: number
  min: Values
  max: Values
  measuredAt?: Partial<Record<keyof Values, number>>
}

export interface PowerPoint {
  at: number
  solar: number | null
  home: number | null
  imported: number | null
  exported: number | null
}

export interface Today {
  solar: number
  home: number
  imported: number
  exported: number
  incomplete: boolean
}

export interface BatteryEnergy {
  weightedPowerW: number
  wattHours: number
  coveredMs: number
}

// Schedule boundaries are local minutes since midnight in the site's time zone.
export interface ChargingSchedule {
  startMinute: number
  endMinute: number
  targetSoc: number
  permitted: boolean
}

export type Overnight =
  | { state: 'unavailable' | 'stale' | 'uncertain' }
  | (ChargingSchedule & { state: 'ready'; observedAt: number; expiresAt: number })

export interface GridCharge {
  startsAt: number
  marginHours: number | null
  projectedSoc: number
  expected?: 'yes' | 'no' | 'near'
  requiredChargeKwh?: number
}

export type BatteryPrediction = (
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

export interface Grid {
  state: 'up' | 'down' | 'unknown'
  since: number | null
  lastDown: number | null
  unavailableSince: number | null
  lastGood: number | null
  outages: { start: number; end: number | null }[]
}

export interface Snapshot {
  reading: Reading | null
  recentPower: RecentPower
  prediction: BatteryPrediction | null
  overnight?: Overnight
  grid: Grid
  range: RangeKey
  historyLoading: boolean
  thresholds: Thresholds
  history: Bucket[]
  today: Today
  timeZone: string
  staleMs: number
  now: number
  dailyPower: PowerPoint[]
  chartGapMs: number
}

// Connections start with a full window. Later events include only changed
// buckets and the timestamp of the oldest bucket still on screen.
export interface Update extends Snapshot {
  reset: boolean
  first: number | null
}

export function mergeUpdate(previous: Snapshot | null, event: Update): Snapshot | null {
  const { first, reset, ...snapshot } = event
  if (previous && event.now < previous.now) return previous
  if (previous?.now === event.now && previous.range === event.range) return previous
  if (!previous) return reset ? snapshot : null
  if (!reset && previous.range !== snapshot.range) return previous

  // A new server process may still be warming its history on reconnect.
  // Keep any newer values the viewer already has, with their original age.
  const power = { ...snapshot.recentPower }
  for (const key of powerChannels) {
    const known = previous.recentPower[key]
    if (known && known.at > (power[key]?.at ?? -Infinity)) power[key] = known
  }
  snapshot.recentPower = power
  if (reset) return snapshot

  // Empty buckets are explicit. A delayed repair replaces only its own
  // timestamp, without erasing more recent measurements.
  const history = new Map<number, Bucket>()
  for (const bucket of previous.history) {
    if (first !== null && bucket.at >= first) history.set(bucket.at, bucket)
  }

  for (const bucket of snapshot.history) history.set(bucket.at, bucket)
  const daily = new Map(previous.dailyPower.map((point) => [point.at, point]))
  for (const point of snapshot.dailyPower) daily.set(point.at, point)

  return { ...snapshot, history: [...history.values()], dailyPower: [...daily.values()] }
}
