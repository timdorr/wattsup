import { setImmediate } from 'node:timers/promises'

import { staleMs } from '../../app/freshness'
import { telemetrySql as sql } from '../db'

import { clock } from './clock'
import type { Energy } from './types'

const binMs = 300_000
const targetGapMs = 180_000
const devices = [1, 2, 3, 4]
const registers = [169, 178, 186, 187, 188, 190]

export interface Measured extends Energy {
  coverage: number[]
  soc: number[]
  peak_pv: number[]
  peak_export: number[]
  start: number
  soc0: number[]
  soc1: number[]
  min_soc: number[]
  below30_h: number[]
  imported: number[]
  exported: number[]
  discharge: number[]
  zero: number[]
}

interface Charge {
  id: number
  at: number
  soc: number
}

export async function snapshot(at: number) {
  const units = await sql<Charge[]>`
    SELECT DISTINCT ON (device_id) device_id AS id,
      (extract(epoch FROM time) * 1000)::float8 AS at, value AS soc
    FROM public.metrics
    WHERE register_address = 184 AND device_id BETWEEN 1 AND 4
      AND time > ${at - staleMs} AND time <= ${at}
    ORDER BY device_id, time DESC
  `
  if (
    units.length !== 4 ||
    units.some(
      (u, i) =>
        u.id !== i + 1 ||
        !Number.isInteger(u.soc) ||
        u.soc < 20 ||
        u.soc > 100 ||
        !Number.isFinite(u.at) ||
        u.at > at ||
        at - u.at >= staleMs,
    )
  )
    return null

  // All four report one bank. Use the newest SOC and audit the oldest timestamp.
  const newest = units.reduce((a, b) => (b.at > a.at ? b : a))
  return { soc: newest.soc, observedAt: Math.min(...units.map((u) => u.at)), units }
}

interface Setting {
  id: number
  at: number
  target: number
}

// Only the scorer reads this register, after the entire delivery day is over.
export async function manual(start: number) {
  const { slots, end } = clock(start)
  if (end > Date.now()) throw new Error('Incomplete delivery day')
  const morning = start + slots.indexOf(7 * 12) * binMs
  const samples = await sql<Setting[]>`
    SELECT device_id AS id, (extract(epoch FROM time)*1000)::float8 AS at, value AS target
    FROM public.metrics
    WHERE register_address = 273 AND device_id BETWEEN 1 AND 4
      AND time >= ${start - binMs - targetGapMs} AND time < ${end}
    ORDER BY time, device_id
  `

  const initial = samples.filter((s) => s.at >= start - targetGapMs && s.at <= start)
  const latest = new Map(initial.map((s) => [s.id, s]))
  const missing = new Set(devices.filter((id) => !latest.has(id)))
  const disagree = () => new Set([...latest.values()].map((s) => s.target)).size > 1
  let disagreement = disagree()
  const first = latest.get(1)?.target
  const initialTarget =
    !missing.size && !disagreement && first !== undefined && first >= 20 && first <= 100
      ? first
      : null

  const seen = new Map<number, number>()
  const changes = []
  let changed = false
  for (const sample of samples) {
    const { id, at, target } = sample
    const from = seen.get(id)
    if (from !== undefined && target !== from) {
      const period = at <= start ? 'before' : at < morning ? 'overnight' : 'later'
      changes.push({ ...sample, from, period })
    }
    seen.set(id, target)

    if (at <= start || at >= morning) continue
    const previous = latest.get(id)
    if (previous && at - previous.at > targetGapMs) missing.add(id)
    if (previous && target !== previous.target) changed = true
    latest.set(id, sample)
    disagreement ||= disagree()
  }
  for (const { id, at } of latest.values()) {
    if (morning - at > targetGapMs) missing.add(id)
  }

  return {
    target: missing.size || changed || disagreement ? null : initialTarget,
    initial_target: initialTarget,
    changed,
    disagreement,
    missing: [...missing].sort(),
    changes,
    samples,
  }
}

interface Reading {
  id: number
  reg: number
  us: number
  value: number
}

// Mean positive kW of a linear segment, retaining the triangle at a sign change.
function positive(a: number, b: number) {
  if (a <= 0 && b <= 0) return 0
  if (a >= 0 && b >= 0) return (a + b) / 2
  return Math.max(a, b) ** 2 / (2 * Math.abs(a - b))
}

interface Channel {
  reg: number
  cursor: number
  points: Reading[]
}

// The query orders the samples. Advance each stream only as far as the
// interval's left edge and require a valid bracket on all 24 power channels.
function power(channels: Channel[], left: number, right: number) {
  const site = { grid0: 0, grid1: 0, pv0: 0, pv1: 0, load: 0, battery0: 0, battery1: 0 }
  for (const stream of channels) {
    const { reg, points } = stream
    while (points[stream.cursor + 1]?.us <= left) stream.cursor++
    const a = points[stream.cursor]
    const b = points[stream.cursor + 1]
    if (!b || a.us > left || b.us - a.us > staleMs * 1000) return
    if (a.value == null || b.value == null) return
    if (reg !== 169 && reg !== 190 && Math.min(a.value, b.value) < 0) return

    const slope = (b.value - a.value) / (b.us - a.us)
    const x = a.value + (left - a.us) * slope
    const y = a.value + (right - a.us) * slope
    if (reg === 169) {
      site.grid0 += x * 0.01
      site.grid1 += y * 0.01
    } else if (reg === 178) {
      site.load += ((x + y) / 2) * 0.01
    } else if (reg === 190) {
      site.battery0 += x * 0.001
      site.battery1 += y * 0.001
    } else {
      site.pv0 += x * 0.001
      site.pv1 += y * 0.001
    }
  }
  return site
}

function integrate(day: Measured, at: number, rows: Reading[]) {
  const start = at * 1000
  const end = (at + binMs) * 1000
  const gap = staleMs * 1000
  const channels = devices.flatMap(() =>
    registers.map((reg) => ({ reg, cursor: 0, points: [] as Reading[] })),
  )
  const soc: Reading[] = []
  const knots = new Set([start, end])
  for (const row of rows) {
    if (row.us > start && row.us < end) knots.add(row.us)
    if (row.reg === 184) {
      if (Number.isInteger(row.value) && row.value >= 0 && row.value <= 100) soc.push(row)
      const expiry = row.us + gap
      if (expiry > start && expiry < end) knots.add(expiry)
    } else {
      const channel = channels[(row.id - 1) * registers.length + registers.indexOf(row.reg)]
      channel.points.push(row)
    }
  }

  let socIndex = 0
  let first = NaN
  let last = NaN
  let minimum = Infinity
  let coverage = 0
  let zero = 0
  let longestZero = 0
  let peakPV = 0
  let peakExport = 0
  const sum = { solar: 0, home: 0, imported: 0, exported: 0, discharge: 0, soc: 0, below: 0 }

  // Split at every sample and SOC expiry. A missing bracket interrupts
  // coverage, so it cannot be mistaken for a zero-grid interval.
  const times = [...knots].sort((a, b) => a - b)
  for (let i = 1; i < times.length; i++) {
    const left = times[i - 1]
    const right = times[i]
    while (soc[socIndex + 1]?.us <= left) socIndex++
    const held = soc[socIndex]
    const flow = power(channels, left, right)
    if (!flow || !held || held.us > left || left - held.us >= gap) {
      zero = 0
      continue
    }

    const duration = right - left
    if (!coverage) first = held.value
    last = held.value
    minimum = Math.min(minimum, held.value)
    sum.soc += held.value * duration
    if (held.value < 30) sum.below += duration
    coverage += duration

    const { load, pv0, pv1, grid0, grid1, battery0, battery1 } = flow
    sum.home += load * duration
    sum.solar += ((pv0 + pv1) * duration) / 2
    sum.imported += positive(grid0, grid1) * duration
    sum.exported += positive(-grid0, -grid1) * duration
    sum.discharge += positive(battery0, battery1) * duration
    peakExport = Math.max(peakExport, -grid0, -grid1)
    peakPV = Math.max(peakPV, pv0, pv1)
    zero = grid0 === 0 && grid1 === 0 ? zero + duration : 0
    longestZero = Math.max(longestZero, zero)
  }

  // Match the study: scale each supported mean to five minutes of energy.
  const scale = 1 / (coverage * 12)
  day.coverage.push(coverage / 1e6)
  day.zero.push(longestZero / 1e6)
  day.solar.push(sum.solar * scale)
  day.home.push(sum.home * scale)
  day.imported.push(sum.imported * scale)
  day.exported.push(sum.exported * scale)
  day.discharge.push(sum.discharge * scale)
  day.soc0.push(first)
  day.soc1.push(last)
  day.soc.push(sum.soc / coverage)
  day.min_soc.push(coverage ? minimum : NaN)
  day.below30_h.push(sum.below / 3.6e9)
  day.peak_export.push(coverage ? peakExport : NaN)
  day.peak_pv.push(coverage ? peakPV : NaN)
}

export async function day(start: number): Promise<Measured> {
  const { end } = clock(start)
  if (end + staleMs > Date.now()) throw new Error('Incomplete delivery day')
  const result: Measured = {
    start,
    coverage: [],
    zero: [],
    solar: [],
    home: [],
    imported: [],
    exported: [],
    discharge: [],
    soc0: [],
    soc1: [],
    soc: [],
    min_soc: [],
    below30_h: [],
    peak_export: [],
    peak_pv: [],
  }
  // One short query at a time with interpolation margins. Leave the connection
  // pool and the event loop available to ordinary page and alert requests.
  for (let at = start; at < end; at += binMs) {
    const rows = await sql<Reading[]>`
      SELECT device_id AS id, register_address AS reg, (extract(epoch FROM time)*1000000)::float8 AS us, value
      FROM public.metrics
      WHERE time BETWEEN ${at - staleMs} AND ${at + binMs + staleMs}
        AND device_id BETWEEN 1 AND 4 AND register_address IN (169,178,184,186,187,188,190)
      ORDER BY time
    `
    integrate(result, at, rows)
    await setImmediate()
  }
  return result
}

export function sufficientCoverage(coverage: number[], slots: number) {
  return (
    coverage.length === slots &&
    coverage.every((s) => s >= 240) &&
    coverage.reduce((a, b) => a + b, 0) >= 0.98 * slots * 300
  )
}

export function exclusion(measured: Measured) {
  const { slots } = clock(measured.start)
  for (const values of Object.values(measured)) {
    if (
      Array.isArray(values) &&
      (values.length !== slots.length || !values.every(Number.isFinite))
    )
      return 'missing telemetry'
  }
  if (!sufficientCoverage(measured.coverage, slots.length)) return 'insufficient coverage'
  return operatingIssue(measured, slots)
}

function operatingIssue(measured: Measured, slots: number[]) {
  if (measured.soc0[0] < 20 || measured.soc1[slots.length - 1] < 20) return 'SOC'
  let bypass = 0
  for (const [i, slot] of slots.entries()) {
    if (!measured.coverage[i]) {
      bypass = 0
      continue
    }
    if (
      measured.soc[i] < 18 ||
      Math.abs(measured.soc0[i] - measured.soc1[i]) > 5 ||
      (measured.coverage[i - 1] > 0 && Math.abs(measured.soc0[i] - measured.soc0[i - 1]) > 5)
    )
      return 'SOC'
    const gridOnly =
      slot >= 7 * 12 &&
      slot < 23 * 12 &&
      measured.soc[i] > 25 &&
      measured.imported[i] > 0.3 &&
      measured.discharge[i] < 0.05
    bypass = gridOnly ? bypass + 1 : 0
    if (bypass >= 6) return 'daytime override'
  }
  if (measured.zero.some((s) => s >= 10)) return 'possible outage'
  return null
}

// Keep provisional totals out of the immutable ledger while waiting for late samples.
export const pendingTotals = new Map<
  string,
  { solar: number; home: number; minimum: number; target: number | null }
>()

// Display only. Never replace the original bins used for scoring and training.
export function interpolatedEnergy(actual: Measured, start: number, reason: string) {
  if (reason !== 'missing telemetry' && reason !== 'insufficient coverage') return null
  const { slots } = clock(start)
  const { coverage, solar, home } = actual
  const n = slots.length
  const soc = [actual.soc, actual.soc0, actual.soc1, actual.min_soc]
  const channels = [solar, home, actual.zero, actual.imported, actual.discharge, ...soc]
  if (
    actual.start !== start ||
    coverage?.length !== n ||
    !coverage.some((s) => s < 240) ||
    coverage.some((s) => !Number.isFinite(s) || s < 0 || s > 300) ||
    coverage.reduce((sum, s) => sum + s, 0) < n * 300 * 0.98 ||
    channels.some(
      (values) =>
        values?.length !== n ||
        values.some((v, i) => coverage[i] > 0 && (!Number.isFinite(v) || v < 0)),
    ) ||
    soc.some((values) => values.some((v, i) => coverage[i] > 0 && (v < 18 || v > 100))) ||
    operatingIssue(actual, slots)
  )
    return null

  // Consecutive partially supported bins share the same two fully measured anchors.
  let pv = 0
  let load = 0
  let missing = 0
  let left = -1
  for (let right = 0; right < n; right++) {
    if (coverage[right] !== 300) {
      missing += 300 - coverage[right]
      // A 20-minute interruption can touch five bins including both partial edges.
      if (left < 0 || missing > 1200 || right - left > 5) return null
      continue
    }
    pv += solar[right]
    load += home[right]
    for (let i = left + 1; i < right; i++) {
      const fraction = coverage[i] / 300
      const t = (i - left) / (right - left)
      // Each stored mean is already scaled to a full five minutes.
      const energy = (values: number[]) => {
        const estimate = values[left] + t * (values[right] - values[left])
        return fraction === 0 ? estimate : values[i] * fraction + estimate * (1 - fraction)
      }
      pv += energy(solar)
      load += energy(home)
    }
    left = right
    missing = 0
  }
  if (left !== n - 1) return null
  const minimum = Math.min(...actual.min_soc.filter((_, i) => coverage[i] > 0))
  return { solar: pv, home: load, minimum }
}
