import { powerChannels, type Bucket, type Reading, type RecentPower } from '../model.ts'

import type { Site } from './site.ts'

export interface Metric {
  time: Date
  device_id: number
  register_address: number
  value: number
}

// A sweep takes about 310 ms. Devices run independently every ~1.36 s.
// Allow normal phase differences, but never bridge a multi-second Modbus retry.
export const skewMs = 2500

function key(device: number, register: number) {
  return `${device}/${register}`
}

function contributions(site: Site) {
  function meters({ meters, register, wattsPerUnit }: Site['home']) {
    return meters.map((group) => ({
      sources: group.map((device) => key(device, register)),
      factor: wattsPerUnit,
    }))
  }

  const capacity = site.soc.banks.reduce((sum, bank) => sum + (bank.usableKwh ?? 1), 0)

  return {
    solar: site.solar.inputs.flatMap(({ device, registers }) =>
      registers.map((register) => ({
        sources: [key(device, register)],
        factor: site.solar.wattsPerUnit,
      })),
    ),
    home: meters(site.home),
    battery: meters(site.battery),
    grid: meters(site.grid),
    soc: site.soc.banks.map((bank) => ({
      sources: bank.devices.map((device) => key(device, site.soc.register)),
      factor: (bank.usableKwh ?? 1) / capacity,
    })),
  }
}

type Groups = ReturnType<typeof contributions>

function aggregate(
  groups: Groups,
  latest: Map<string, Metric>,
  cutoff: number,
): Reading | null {
  let at = -Infinity
  let solarAt: number | null = null
  let homeAt: number | null = null
  let batteryAt: number | null = null
  let gridAt: number | null = null
  let socAt: number | null = null
  let hasPowerInput = false

  function total(name: keyof Groups) {
    let sum = 0
    let measured = -Infinity
    let complete = true

    for (const { sources, factor } of groups[name]) {
      // Devices reporting the same meter or bank are alternatives. Count just
      // the newest reading, even when the other copies are also available.
      let newest: Metric | undefined

      for (const source of sources) {
        const row = latest.get(source)
        if (!row || row.time.getTime() < cutoff || !Number.isFinite(row.value)) continue
        if (name === 'soc' && (row.value < 0 || row.value > 100)) continue
        if ((name === 'solar' || name === 'home') && row.value * factor < 0) continue

        if (!newest || row.time > newest.time) newest = row
      }

      if (!newest) {
        complete = false
        continue
      }

      // An aggregate percentage is only as fresh as its oldest bank.
      if (name === 'soc') socAt = Math.min(socAt ?? Infinity, newest.time.getTime())
      else hasPowerInput = true

      sum += newest.value * factor
      measured = Math.max(measured, newest.time.getTime())
    }

    if (!complete) return null

    // A later update on one channel must not refresh another channel's
    // display lifetime or advance a grid confirmation.
    if (name === 'solar') solarAt = measured
    if (name === 'home') homeAt = measured
    if (name === 'battery') batteryAt = measured
    if (name === 'grid') gridAt = measured
    at = Math.max(at, measured)

    // Keep fractional calibrated battery watts through integration. The
    // widget API rounds magnitudes independently of the history.
    if (name === 'soc' || name === 'battery') return sum
    return Math.round(sum)
  }

  const solar = total('solar')
  const home = total('home')
  const battery = total('battery')
  const grid = total('grid')
  const soc = total('soc')

  if (!hasPowerInput || !Number.isFinite(at)) return null

  // These seven registers have no independent utility or backup status.
  // Only the incident evaluator may infer connectivity from exchange.
  return {
    at,
    solar,
    home,
    battery,
    grid,
    solarAt,
    homeAt,
    batteryAt,
    gridAt,
    soc,
    socAt: soc === null ? null : socAt,
    utility: null,
    backup: false,
  }
}

// Rows must be ordered by measurement time, including the skew window before
// the requested range. Grouping by second bounds frame count without rounding
// the timestamps used for freshness or energy integration.
export function readings(site: Site, rows: Metric[], from: number): Reading[] {
  const groups = contributions(site)
  const latest = new Map<string, Metric>()
  const allowed = new Set(
    Object.values(groups).flatMap((list) => list.flatMap((g) => g.sources)),
  )
  const frames: Reading[] = []
  let lastTime = -Infinity

  function flush() {
    if (lastTime < from) return

    const frame = aggregate(groups, latest, lastTime - skewMs)
    if (frame && frame.at >= from && frame.at > (frames.at(-1)?.at ?? -Infinity)) {
      frames.push(frame)
    }
  }

  for (const row of rows) {
    const source = key(row.device_id, row.register_address)
    if (!allowed.has(source)) continue

    const time = row.time.getTime()
    if (Math.floor(time / 1000) !== Math.floor(lastTime / 1000)) flush()

    latest.set(source, row)
    lastTime = time
  }

  flush()
  return frames
}

// The top row can show values from different sweeps. Keep them separate
// from the aligned frames used by the API, history, predictions and alerts.
export function recentPower(
  rows: (Reading | Bucket)[],
  previous: RecentPower = {},
): RecentPower {
  const latest = { ...previous }

  for (const row of rows) {
    for (const key of powerChannels) {
      const watts = row[key]
      if (watts === null) continue

      // Archived buckets store the last measured time of each series.
      // Never use the bucket boundary as a measurement timestamp.
      const measured = 'min' in row ? (row.measuredAt?.[key] ?? null) : row[`${key}At`]
      const at = measured === undefined ? row.at : measured
      if (at === null || at < (latest[key]?.at ?? -Infinity)) continue

      latest[key] = { watts, at }
    }
  }

  return latest
}
