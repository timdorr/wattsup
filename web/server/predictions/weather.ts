import { setTimeout as delay } from 'node:timers/promises'

import { clock, hour, minute } from './clock.ts'
import type { Site } from './solar.ts'
import { type Model, models, type Weather } from './types.ts'

const fields = {
  ghi: ['shortwave_radiation', 'W/m²'],
  dni: ['direct_normal_irradiance', 'W/m²'],
  dhi: ['diffuse_radiation', 'W/m²'],
  temp: ['temperature_2m', '°C'],
  cloud: ['cloud_cover', '%'],
  humidity: ['relative_humidity_2m', '%'],
} as const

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

export function candidates(start: number, before: number) {
  const result: number[] = []
  const { end } = clock(start)
  // Only extended HRRR runs reach the next evening. Request 48 hourly
  // endpoints (lead 0 through 47) from an explicit UTC cycle on each product.
  const latest = Math.floor(Math.min(start, before - 1) / (6 * hour)) * 6 * hour
  for (let run = latest; end - run <= 47 * hour; run -= 6 * hour) result.push(run)
  return result
}

export function eligible(start: number, source: Model, packet: Run) {
  const cutoff = start - 5 * minute
  return (
    packet.source === source &&
    packet.selector === models[source] &&
    candidates(start, cutoff).includes(packet.run) &&
    packet.run <= packet.fetched &&
    packet.fetched < cutoff &&
    (packet.published === null || (packet.run <= packet.published && packet.published < cutoff))
  )
}

interface ResponseBody {
  utc_offset_seconds: number
  hourly: Record<string, unknown[]> & { time: string[] }
  hourly_units: Record<string, string>
  model_version?: string
}

function bounded(value: unknown, low: number, high: number) {
  return typeof value === 'number' && value >= low && value <= high ? value : null
}

export function validate(input: Weather, start: number, end = clock(start).end) {
  const length = (end - start) / hour + 1
  for (const key of Object.keys(fields) as (keyof Weather)[]) {
    if (!Array.isArray(input[key]) || input[key].length !== length) throw new Error('Short run')
  }
  if (
    input.ghi.slice(1).some((v) => bounded(v, 0, 1500) === null) ||
    input.cloud.some((v) => bounded(v, 0, 100) === null) ||
    input.temp.some((v) => bounded(v, -90, 65) === null)
  )
    throw new Error('Incomplete forecast')

  return input
}

export function parse(body: ResponseBody, run: number, start: number, end = clock(start).end) {
  const { hourly, hourly_units: units } = body
  if (
    body.utc_offset_seconds !== 0 ||
    !Array.isArray(hourly.time) ||
    hourly.time.some((iso, i) => Date.parse(iso + 'Z') !== run + i * hour)
  )
    throw new Error('Wrong cycle or UTC clock')

  const first = (start - run) / hour
  const last = (end - run) / hour
  if (first < 0 || last >= hourly.time.length) throw new Error('Insufficient forecast horizon')
  function values(key: keyof Weather, optional = false) {
    const [name, unit] = fields[key]
    const all = hourly[name]
    if (!all && optional) return Array<null>(last - first + 1).fill(null)
    if (!Array.isArray(all) || all.length !== hourly.time.length || units[name] !== unit)
      throw new Error('Unexpected weather units or length')
    return all.slice(first, last + 1)
  }
  // The first radiation endpoint describes the hour before delivery.
  const required = (key: keyof Weather) =>
    values(key).map((v) => (typeof v === 'number' ? v : NaN))
  const ghi = required('ghi')
  ghi[0] = 0
  return validate(
    {
      ghi,
      temp: required('temp'),
      cloud: required('cloud'),
      dni: values('dni', true).map((v) => bounded(v, 0, 1800)),
      dhi: values('dhi', true).map((v) => bounded(v, 0, 1800)),
      humidity: values('humidity', true).map((v) => bounded(v, 0, 100)),
    },
    start,
    end,
  )
}

export async function publication(source: Model, run: number) {
  try {
    const response = await fetch(
      `https://api.open-meteo.com/data/${models[source]}/static/meta.json`,
      { signal: AbortSignal.timeout(4000), redirect: 'error' },
    )
    const meta = await response.json()
    if (response.ok && meta.last_run_initialisation_time * 1000 === run) {
      return meta.last_run_availability_time * 1000
    }
  } catch {
    // A completed single-run response still establishes availability.
  }
  return null
}

export function forecastUrl(site: Site, source: Model, run: number, days: number) {
  const url = new URL('https://single-runs-api.open-meteo.com/v1/forecast')
  url.search = new URLSearchParams({
    models: models[source],
    run: new Date(run).toISOString().slice(0, 16),
    latitude: String(site.latitude),
    longitude: String(site.longitude),
    forecast_days: String(days),
    hourly: Object.values(fields)
      .map(([name]) => name)
      .join(','),
  }).toString()

  return url
}

export async function latest(
  site: Site,
  source: Model,
  start: number,
  now: () => number,
  cached?: Run,
) {
  const cutoff = start - 5 * minute
  const failures: string[] = []
  for (const run of candidates(start, Math.min(now(), cutoff))) {
    if (cached && cached.run >= run) break
    const url = forecastUrl(site, source, run, 2)

    for (let attempt = 0; attempt < 2; attempt++) {
      const budget = Math.min(15000, cutoff - now())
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
        } else {
          const data: ResponseBody = await response.json()
          const weather = parse(data, run, start)
          const fetched = now()
          const published = await publication(source, run)
          const packet: Run = {
            source,
            run,
            fetched,
            published,
            selector: models[source],
            provider: 'Open-Meteo Single Runs',
            version: data.model_version ?? null,
            weather,
            failures,
          }
          if (eligible(start, source, packet) && now() < cutoff) return { packet, failures }
          failures.push(`${run} late`)
          break
        }
      } catch {
        // Network errors can include the entire private point URL.
        failures.push(`${run} network or invalid run`)
      }
      if (!attempt) await delay(1000)
    }
  }
  return { failures }
}
