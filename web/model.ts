export const bucketMs = 20_000
export const bucketCount = 540
export const windowMs = bucketMs * bucketCount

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
  history: Bucket[]
  today: Today
  timeZone: string
  staleMs: number
  now: number
  demo: boolean
}

// A new stream starts with a snapshot. Subsequent events replace the history
// suffix starting at the first changed bucket (including any backfill).
export interface Update extends Snapshot {
  from: number | null
  first: number | null
}
