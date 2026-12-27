import type { ChargingSchedule, Overnight } from '../app/model'

import type { Metric } from './measurements'
import { touRegisters, type Tou } from './site'

function minutes(hhmm: number) {
  const minute = hhmm % 100
  if (hhmm > 2359 || minute >= 60) return null

  return Math.floor(hhmm / 100) * 60 + minute
}

function decode(mapping: Tou, address: number, value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) return null
  if (address === mapping.flagsRegister) return Number((value & mapping.chargeMask) !== 0)
  if (address === mapping.targetSocRegister) return value <= 100 ? value : null
  return minutes(value)
}

function matches(a: ChargingSchedule | undefined, b: ChargingSchedule) {
  return (
    a?.targetSoc === b.targetSoc &&
    a.permitted === b.permitted &&
    a.startMinute === b.startMinute &&
    a.endMinute === b.endMinute
  )
}

// A shared bank has one schedule. Count complete devices, but allow a fresh
// contradictory word on even a partially connected device to veto agreement.
export function createOvernight(mapping: Tou) {
  const devices = new Map(mapping.devices.map((id) => [id, new Map<number, Metric>()]))
  const addresses = touRegisters(mapping)
  const maxAge = mapping.maxAgeSeconds * 1000
  const majority = Math.floor(devices.size / 2) + 1

  let accepted: ChargingSchedule | undefined
  let pending: { schedule: ChargingSchedule; through: number } | undefined
  let conflict = false
  let latest: Overnight = { state: 'unavailable' }

  function resolve(now: number): Overnight {
    const values = new Map<number, number>()
    const complete: number[] = []
    let newest = -Infinity
    let stale = false

    for (const words of devices.values()) {
      let oldest = Infinity

      for (const address of addresses) {
        const word = words.get(address)
        const at = word?.time.getTime()
        if (!word || at === undefined || now - at >= maxAge) {
          if (word) stale = true
          oldest = -Infinity
          continue
        }

        const value = decode(mapping, address, word.value)
        if (value === null) return { state: 'unavailable' }
        if (values.has(address) && values.get(address) !== value) {
          conflict = true
          pending = undefined
          return { state: 'uncertain' }
        }

        values.set(address, value)
        oldest = Math.min(oldest, at)
        newest = Math.max(newest, at)
      }

      if (Number.isFinite(oldest)) complete.push(oldest)
    }

    if (complete.length < majority) return { state: stale ? 'stale' : 'unavailable' }

    const schedule = {
      startMinute: values.get(mapping.startRegister)!,
      endMinute: values.get(mapping.endRegister)!,
      targetSoc: values.get(mapping.targetSocRegister)!,
      permitted: values.get(mapping.flagsRegister) === 1,
    }
    if (schedule.startMinute === schedule.endMinute) return { state: 'unavailable' }

    // Age the whole schedule by the oldest word required for a quorum.
    const observedAt = complete.sort((a, b) => b - a)[majority - 1]

    // A single configured device is authoritative. For parallel readbacks,
    // confirm changes with a second independent collection.
    if (devices.size > 1 && (accepted || conflict) && !matches(accepted, schedule)) {
      if (!pending || !matches(pending.schedule, schedule)) {
        pending = { schedule, through: newest }
      }
      if (observedAt <= pending.through) return { state: 'uncertain' }
    }

    accepted = schedule
    conflict = false
    pending = undefined
    return { state: 'ready', ...schedule, observedAt, expiresAt: observedAt + maxAge }
  }

  function observe(rows: Metric[], now: number) {
    for (const row of rows) {
      const words = devices.get(row.device_id)
      if (!words || !addresses.includes(row.register_address)) continue

      const previous = words.get(row.register_address)
      const at = row.time.getTime()
      if (at <= now && (!previous || at > previous.time.getTime())) {
        words.set(row.register_address, row)
      }
    }

    latest = resolve(now)
    if (latest.state !== 'ready' && latest.state !== 'uncertain') pending = undefined
  }

  function current(now: number): Overnight {
    if (latest.state === 'ready' && latest.expiresAt <= now) return { state: 'stale' }
    return latest
  }

  return { observe, current }
}

// Refresh without waiting for a viewer. A failed lookup can only age the
// cache. The power sampler and incident monitor never receive these rows.
export function watchOvernight(mapping: Tou, load: (now: number) => Promise<Metric[]>) {
  const settings = createOvernight(mapping)
  const interval = Math.min(10_000, (mapping.maxAgeSeconds * 1000) / 2)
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
