export const models = {
  IFS: 'ecmwf_ifs',
  HRRR: 'ncep_hrrr_conus',
  RRFS: 'ncep_rrfs_conus',
} as const

export type Model = keyof typeof models
export type Source = 'A' | Model
export const providers = Object.keys(models) as Model[]
export const sources: Source[] = ['A', ...providers]

// kWh per five minutes, mean shared SOC (%) and peak powers (kW).
export interface Actual {
  solar: number[]
  home: number[]
  soc: number[]
  peak_export: number[]
  peak_pv: number[]
  coverage: number[]
}

// UTC hourly endpoints. Radiation (W/m²) belongs to the preceding hour.
export interface Weather {
  ghi: number[]
  dni: (number | null)[]
  dhi: (number | null)[]
  temp: number[]
  cloud: number[]
  humidity: (number | null)[]
}
