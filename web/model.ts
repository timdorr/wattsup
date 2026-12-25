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

export interface Reading extends Values {
  at: number
  utility: 'up' | 'down' | null
  backup: boolean
}

export interface Bucket extends Values {
  at: number
  min: Values
  max: Values
}

export interface Today {
  solar: number
  home: number
  imported: number
  exported: number
  incomplete: boolean
}

export interface Grid {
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
  grid: Grid
  range: RangeKey
  historyLoading: boolean
  thresholds: Thresholds
  history: Bucket[]
  today: Today
  timeZone: string
  staleMs: number
  now: number
  demo: boolean
}

// Connections start with a full window. Later events include only changed
// buckets and the timestamp of the oldest bucket still on screen.
export interface Update extends Snapshot {
  reset: boolean
  first: number | null
}
