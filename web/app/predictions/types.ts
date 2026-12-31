export const models = ['IFS', 'HRRR', 'RRFS'] as const
export type Model = (typeof models)[number]

export interface Metrics {
  solar: number
  home: number
  minimum: number
  target: number
}

export interface Projection extends Metrics {
  asOf: number
  status: 'preview' | 'official' | 'warming'
  // Includes both endpoints. One SOC sample every 15 elapsed minutes.
  curve: number[]
}

export interface Night {
  date: string
  morning: number
  plans: Partial<Record<Model, Projection>>
}

export interface HistoryDay {
  date: string
  measured: { [K in keyof Metrics]: number | null } | null
  incomplete?: boolean
  interpolated?: boolean
  forecasts: Partial<Record<Model, Metrics>>
}

export interface PredictionPage {
  now: number
  configured: number | null
  nights: Night[]
  history: HistoryDay[]
  state: 'active' | 'pending' | 'unavailable' | 'configuration'
}
