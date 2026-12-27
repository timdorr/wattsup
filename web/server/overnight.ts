import { isDeepStrictEqual } from 'node:util'

import type { ChargingSchedule, Overnight } from '../app/model'

import type { Metric } from './measurements'
import { touRegisters, type Tou } from './site'

function decode({ register_address, value }: Metric, mapping: Tou) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) return null
  if (register_address === mapping.flagsRegister) {
    return Number((value & mapping.chargeMask) !== 0)
  }
  if (register_address === mapping.targetSocRegister) return value <= 100 ? value : null

  // Schedule times are decimal HHMM.
  const minutes = value % 100
  if (value > 2359 || minutes >= 60) return null
  return Math.floor(value / 100) * 60 + minutes
}

export function createOvernight(mapping: Tou) {
  const registers = touRegisters(mapping)
  const devices = new Map(mapping.devices.map((id) => [id, new Map<number, Metric>()]))
  const maxAge = mapping.maxAgeSeconds * 1000

  let latest: Overnight = { state: 'unavailable' }
  let accepted: ChargingSchedule | undefined
  let pending: { schedule: ChargingSchedule; through: number } | undefined
  let disputed = false

  function resolve(now: number): Overnight {
    const values: Record<number, number> = {}
    const complete: number[] = []
    let newest = -Infinity
    let stale = false

    // A fresh disagreement matters even on a device missing other fields.
    for (const readings of devices.values()) {
      let oldest = Infinity
      for (const address of registers) {
        const row = readings.get(address)
        if (!row) continue

        const at = row.time.getTime()
        oldest = Math.min(oldest, at)
        if (now - at >= maxAge) {
          stale = true
          continue
        }

        const value = decode(row, mapping)
        if (value === null) return { state: 'unavailable' }
        if (address in values && values[address] !== value) {
          disputed = true
          pending = undefined
          return { state: 'uncertain' }
        }
        values[address] = value
        newest = Math.max(newest, at)
      }
      if (readings.size === registers.length && now - oldest < maxAge) complete.push(oldest)
    }

    // The oldest word needed by a strict majority sets the expiry.
    const observedAt = complete.sort((a, b) => b - a)[Math.floor(devices.size / 2)]
    if (observedAt === undefined) return { state: stale ? 'stale' : 'unavailable' }

    const schedule = {
      startMinute: values[mapping.startRegister],
      endMinute: values[mapping.endRegister],
      targetSoc: values[mapping.targetSocRegister],
      permitted: values[mapping.flagsRegister] === 1,
    }
    if (schedule.startMinute === schedule.endMinute) return { state: 'unavailable' }

    // A designated primary is authoritative. Parallel changes need a
    // second collection newer than every word in the first agreeing set.
    if (devices.size > 1 && (accepted || disputed) && !isDeepStrictEqual(accepted, schedule)) {
      if (!pending || !isDeepStrictEqual(pending.schedule, schedule)) {
        pending = { schedule, through: newest }
      }
      if (observedAt <= pending.through) return { state: 'uncertain' }
    }

    accepted = schedule
    disputed = false
    return { state: 'ready', ...schedule, observedAt, expiresAt: observedAt + maxAge }
  }

  function observe(rows: Metric[], now: number) {
    for (const row of rows) {
      const readings = devices.get(row.device_id)
      if (!readings || !registers.includes(row.register_address)) continue

      const previous = readings.get(row.register_address)
      if (row.time.getTime() <= now && (!previous || row.time > previous.time)) {
        readings.set(row.register_address, row)
      }
    }

    latest = resolve(now)
    if (latest.state !== 'uncertain') pending = undefined
  }

  function current(now: number): Overnight {
    if (latest.state === 'ready' && latest.expiresAt <= now) return { state: 'stale' }
    return latest
  }

  return { observe, current }
}

// Refresh without a viewer. Failed queries age the settings independently of power telemetry.
export function watchOvernight(mapping: Tou, load: (now: number) => Promise<Metric[]>) {
  const settings = createOvernight(mapping)
  const interval = Math.min(10, mapping.maxAgeSeconds / 2) * 1000
  let timer: ReturnType<typeof setTimeout> | undefined
  let failed = false
  let closed = false

  async function refresh() {
    let rows: Metric[] = []
    try {
      rows = await load(Date.now())
      if (failed) console.info('TOU query recovered')
      failed = false
    } catch {
      if (!failed && !closed) console.warn('TOU query failed')
      failed = true
    }

    if (closed) return
    settings.observe(rows, Date.now())
    timer = setTimeout(refresh, interval)
  }

  function close() {
    closed = true
    clearTimeout(timer)
  }

  void refresh()
  return { current: settings.current, close }
}
