import type { RangeKey } from './ranges.ts'
import type { Thresholds } from './thresholds.ts'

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
  utility: 'up' | 'down' | 'isolated' | 'conflict' | null
  backup: boolean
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

export type BatteryPrediction =
  | { state: 'holding' | 'full' | 'reserve' | 'unavailable' }
  | {
      state: 'charging' | 'discharging'
      averagePowerKw: number
      remainingKwh: number
      hoursRemaining: number
      targetSoc: number
      gridCharge?: { startsAt: number; marginHours: number }
    }

export interface Grid {
  evidence: 'verified' | 'inferred' | 'unknown'
  state: 'up' | 'down' | 'unknown'
  since: number | null
  lastDown: number | null
  backup: boolean
  unavailableSince: number | null
  lastGood: number | null
  outages: { start: number; end: number | null }[]
}

export interface Snapshot {
  reading: Reading | null
  recentPower: RecentPower
  prediction: BatteryPrediction | null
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
