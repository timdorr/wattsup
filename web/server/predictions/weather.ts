import { setTimeout as delay } from 'node:timers/promises'

import type { Model } from '../../app/predictions/types'

import { clock, hour, minute } from './clock'
import type { Site } from './solar'

// Single Runs returns hourly endpoints, including the initialization hour.
const products = {
  IFS: { selector: 'ecmwf_ifs', hours: 119, days: 5 },
  HRRR: { selector: 'ncep_hrrr_conus', hours: 48, days: 3 },
  RRFS: { selector: 'ncep_rrfs_conus', hours: 84, days: 4 },
}

export interface Weather {
  ghi: number[]
  dni: (number | null)[]
  dhi: (number | null)[]
  temp: number[]
  cloud: number[]
}

export interface Run {
  source: Model
  selector: string
  run: number
  fetched: number
  published: number | null
  provider: string
  version: string | null
  weather: Weather
  failures: string[]
}

const cycle = 6 * hour

export function eligible(start: number, packet: Run) {
  const cutoff = start - 5 * minute
  const { source, selector, run, fetched, published } = packet
  return (
    products[source]?.selector === selector &&
    run % cycle === 0 &&
    clock(start).end - run <= 47 * hour &&
    run <= fetched &&
    fetched < cutoff &&
    (published === null || (run <= published && published < cutoff))
  )
}

interface ResponseBody {
  utc_offset_seconds: number
  hourly: Record<string, unknown[]> & { time: string[] }
  hourly_units: Record<string, string>
  model_version?: string
}

function intervals(body: ResponseBody, run: number, start: number, end: number): Weather {
  const first = (start - run) / hour
  const count = (end - start) / hour + 1
  const { hourly, hourly_units: units } = body
  if (first < 0 || first + count > hourly.time.length) throw new Error('Short forecast')

  function series(name: string, unit: string, min: number, max: number, optional = false) {
    const values = hourly[name]
    if (!values && optional) return Array<null>(count).fill(null)
    if (!Array.isArray(values) || units[name] !== unit || values.length !== hourly.time.length)
      throw new Error('Unexpected weather units or length')
    return values.slice(first, first + count).map((v, i) => {
      // Radiation describes the preceding hour, so the first value is outside this window.
      if (i === 0 && unit === 'W/m²') return 0
      if (typeof v === 'number' && v >= min && v <= max) return v
      if (optional) return null
      throw new Error('Incomplete forecast')
    })
  }

  return {
    ghi: series('shortwave_radiation', 'W/m²', 0, 1500) as number[],
    temp: series('temperature_2m', '°C', -90, 65) as number[],
    cloud: series('cloud_cover', '%', 0, 100) as number[],
    dni: series('direct_normal_irradiance', 'W/m²', 0, 1800, true),
    dhi: series('diffuse_radiation', 'W/m²', 0, 1800, true),
  }
}

function windows(body: ResponseBody, run: number, start: number, hours: number, from?: number) {
  const end = clock(start).end
  if (
    body.utc_offset_seconds !== 0 ||
    body.hourly.time.some((iso, i) => Date.parse(iso + 'Z') !== run + i * hour)
  )
    throw new Error('Wrong cycle or UTC clock')
  const weather = intervals(body, run, start, end)
  const lead = from === undefined ? undefined : intervals(body, run, from, start)
  const later: Weather[] = []
  let at = end
  while (lead && later.length < 2) {
    const next = clock(at).end
    if (next > run + hours * hour) break
    try {
      later.push(intervals(body, run, at, next))
    } catch {
      break
    }
    at = next
  }

  return { weather, lead, later }
}

async function publication(selector: string, run: number) {
  try {
    const response = await fetch(
      `https://api.open-meteo.com/data/${selector}/static/meta.json`,
      { signal: AbortSignal.timeout(4000), redirect: 'error' },
    )
    const meta = await response.json()
    if (response.ok && meta.last_run_initialisation_time * 1000 === run)
      return meta.last_run_availability_time * 1000
  } catch {
    // A completed single-run response still establishes availability.
  }
  return null
}

// Previews also need the bridge to 23:00 and any consecutive full days.
// The official run only needs the one delivery day.
export async function latest(
  site: Site,
  source: Model,
  start: number,
  request: { cached?: Run; from?: number },
) {
  const { from, cached } = request
  const preview = from !== undefined
  const { selector, hours, days } = products[source]
  const cutoff = start - 5 * minute
  const end = clock(start).end
  const newest = Math.floor((from ?? Math.min(Date.now(), cutoff - 1)) / cycle) * cycle
  const earliest = preview ? Math.max(end - hours * hour, newest - 2 * cycle) : end - 47 * hour
  const failures: string[] = []
  for (let run = newest; run >= earliest && run > (cached?.run ?? 0); run -= cycle) {
    const url = new URL('https://single-runs-api.open-meteo.com/v1/forecast')
    url.search = new URLSearchParams({
      models: selector,
      run: new Date(run).toISOString().slice(0, 16),
      latitude: String(site.latitude),
      longitude: String(site.longitude),
      forecast_days: String(preview ? days : 2),
      hourly:
        'shortwave_radiation,direct_normal_irradiance,diffuse_radiation,temperature_2m,cloud_cover',
    }).toString()

    for (let attempt = 0; attempt < (preview ? 1 : 2); attempt++) {
      if (attempt) await delay(1000)
      const budget = Math.min(15000, cutoff - Date.now())
      if (budget < 1000) return { failures: [...failures, 'cutoff'] }
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(budget),
          redirect: 'error',
        })
        if (!response.ok) {
          await response.body?.cancel()
          failures.push(`${run} HTTP ${response.status}`)
          if (response.status === 429) return { failures }
          if (response.status < 500) break
          continue
        }
        const body: ResponseBody = await response.json()
        const { weather, lead, later } = windows(body, run, start, hours, from)
        const fetched = Date.now()
        const published = await publication(selector, run)
        if (
          Date.now() >= cutoff ||
          (published !== null && !(run <= published && published <= fetched))
        ) {
          failures.push(`${run} late`)
          break
        }
        const packet: Run = {
          source,
          selector,
          run,
          weather,
          fetched,
          published,
          provider: 'Open-Meteo Single Runs',
          version: body.model_version ?? null,
          failures,
        }
        return { packet, lead, later, failures }
      } catch {
        // Network errors can include the private point URL.
        failures.push(`${run} network or invalid run`)
      }
    }
  }
  return { failures }
}
