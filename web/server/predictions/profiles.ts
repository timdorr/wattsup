import { setImmediate as yieldLoop } from 'node:timers/promises'

import { models, type Model } from '../../app/predictions/types'

import { clock, hour, minute } from './clock'
import { basis, predict, train, type Site, type SolarStats } from './solar'
import type { Measured } from './telemetry'
import type { Energy, Source } from './types'
import type { Weather } from './weather'

interface Pair {
  stats: SolarStats
  temp: number[]
}

export interface Training extends Energy {
  start: number
  pairs: Partial<Record<Model, Pair>>
}

// Compute the expensive geometry once per historical run, outside the issue window.
export async function training(
  start: number,
  site: Site,
  actual: Measured,
  runs: Partial<Record<Model, Weather>>,
) {
  const pairs: Training['pairs'] = {}
  for (const model of models) {
    const run = runs[model]
    if (!run) continue
    await yieldLoop()
    pairs[model] = { stats: train(basis(start, site, run), actual), temp: run.temp }
  }
  return { start, solar: actual.solar, home: actual.home, pairs }
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
const night = (slot: number) => slot < 7 * 12 || slot >= 23 * 12

// One vote per historical day per civil slot. Average both copies of a fall
// hour. A spring gap has no vote and never stands for zero energy.
function civil(start: number, values: number[]) {
  const sums = Array<number>(288).fill(0)
  const counts = Array<number>(288).fill(0)
  for (const [i, slot] of clock(start).slots.entries()) {
    sums[slot] += values[i]
    counts[slot]++
  }
  return sums.map((v, i) => v / counts[i])
}

function recent(rows: number[][]) {
  const week = rows.slice(-7)
  return Array.from({ length: 288 }, (_, i) =>
    mean(week.map((row) => row[i]).filter(Number.isFinite)),
  )
}

function lag(temp: number[]) {
  const sums = [0]
  return Array.from({ length: (temp.length - 1) * 12 }, (_, i) => {
    const h = Math.floor(i / 12)
    const t = temp[h] + (((i % 12) + 0.5) / 12) * (temp[h + 1] - temp[h])
    sums.push(sums[i] + t)
    const from = Math.max(0, i + 1 - 24)
    return (sums[i + 1] - sums[from]) / (i + 1 - from)
  })
}

const heat = (t: number) => Math.max(0, 18 - t)
const cool = (t: number) => Math.max(0, t - 22)

// Remove the time-of-day mean, then solve the two-variable nonnegative
// ridge regression separately inside and outside the charging window.
function slopes(temps: number[][], loads: number[][], overnight: boolean) {
  let hh = 0,
    cc = 0,
    hc = 0,
    hy = 0,
    cy = 0
  for (let j = 0; j < 288; j++) {
    if (night(j) !== overnight) continue
    const rows = temps
      .map((t, i) => ({ h: heat(t[j]), c: cool(t[j]), y: loads[i][j] * 12 }))
      .filter((r) => Number.isFinite(r.y))
    const heatMean = mean(rows.map((r) => r.h))
    const coolMean = mean(rows.map((r) => r.c))
    const base = mean(rows.map((r) => r.y))
    for (const row of rows) {
      const h = row.h - heatMean,
        c = row.c - coolMean,
        y = row.y - base
      hh += h * h + 1
      cc += c * c + 1
      hc += h * c
      hy += h * y
      cy += c * y
    }
  }
  const det = hh * cc - hc * hc
  const h = (hy * cc - cy * hc) / det,
    c = (cy * hh - hy * hc) / det
  if (h >= 0 && c >= 0) return { heat: h, cool: c }
  const a = Math.max(0, hy) / hh,
    b = Math.max(0, cy) / cc
  return a * hy >= b * cy ? { heat: a, cool: 0 } : { heat: 0, cool: b }
}

function adjusted(
  slots: number[],
  temp: number[],
  pairs: { start: number; home: number[]; pair: Pair }[],
) {
  const temps = pairs.map((d) => civil(d.start, lag(d.pair.temp)))
  const loads = pairs.map((d) => civil(d.start, d.home))
  const fit = { night: slopes(temps, loads, true), day: slopes(temps, loads, false) }
  const base = recent(loads)
  const priorHeat = recent(temps.slice(-7).map((d) => d.map(heat)))
  const priorCool = recent(temps.slice(-7).map((d) => d.map(cool)))
  const current = lag(temp)
  const home = slots.map((s, i) => {
    const slope = night(s) ? fit.night : fit.day
    const delta =
      slope.heat * (heat(current[i]) - priorHeat[s]) +
      slope.cool * (cool(current[i]) - priorCool[s])
    return Math.max(0, base[s] + delta / 12)
  })
  return { home, fit }
}

export function profile(
  start: number,
  site: Site,
  history: Training[],
  source: Source,
  run?: Weather,
  from = start,
) {
  if (history.length < 7) throw new Error('Insufficient history')
  // A preview can start partway through today's profile.
  const slots = clock(start).slots.slice((from - start) / (5 * minute))
  const week = history.slice(-7)
  const baseline = (key: 'solar' | 'home') => {
    const values = recent(week.map((d) => civil(d.start, d[key])))
    return slots.map((s) => values[s])
  }
  const solar = baseline('solar')
  const home = baseline('home')
  const reasons: string[] = []
  const stale = (day: number) => start - clock(day).end > 14 * 24 * hour
  if (stale(week[0].start)) reasons.push('stale history')
  const baselineDays = week.map((d) => clock(d.start).day)
  if (source === 'A') return { solar, home, baselineDays, reasons }
  if (!run) throw new Error('Missing run')

  const pairs = history.flatMap((d) => {
    const pair = d.pairs[source]
    return pair ? [{ start: d.start, home: d.home, pair }] : []
  })
  const model = basis(from, site, run)
  const pv = predict(
    model,
    pairs.map((d) => d.pair.stats),
    solar,
  )
  if (!pv.coefficients) reasons.push('solar warm-up capped at baseline energy')
  const load =
    pairs.length >= 7 && !stale(pairs[pairs.length - 7].start)
      ? adjusted(slots, run.temp, pairs)
      : null
  if (!load) reasons.push('temperature warm-up using baseline demand')
  return {
    ...pv,
    home: load?.home ?? home,
    reasons,
    baselineDays,
    pairs: pairs.length,
    loadDays: load ? pairs.slice(-7).map((d) => clock(d.start).day) : baselineDays,
    slopes: load?.fit,
    rawSolar: pv.coefficients ? undefined : model.physical.map((kw) => kw / 12),
  }
}
