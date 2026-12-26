import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Grid, Reading } from '../model.ts'
import { rangeSpec } from '../ranges.ts'

import { createDelivery, type Outbox } from './delivery.ts'
import { skewMs } from './measurements.ts'

export const defaultWindows = {
  lossMs: 10_000,
  restoreMs: 10_000,
  unavailableMs: 30_000,
  recoverMs: 10_000,
}

interface Options {
  site: string
  timeZone: string
  staleMs: number
  stateDirectory: string
  webhook?: string
  windows?: Partial<typeof defaultWindows>
}

interface Outage {
  start: number
  lastDown: number
  interrupted: boolean
}

interface State {
  started: number | null
  lastGood: number | null
  unavailableSince: number | null
  outage: Outage | null
  completed: Grid['outages']
  outbox: Outbox
}

function load(path: string): State {
  // Never silently reset open incidents or unsent notifications on a read error.
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'))

  return {
    started: null,
    lastGood: null,
    unavailableSince: null,
    outage: null,
    completed: [],
    outbox: { pending: [], limitedUntil: 0 },
  }
}

function duration(ms: number) {
  if (ms < 60_000) return `${Math.round(ms / 1000)} seconds`
  const minutes = Math.round(ms / 60_000)

  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

function meterTime(reading: Reading, now: number, staleMs: number) {
  const at = reading.gridAt === undefined ? reading.at : reading.gridAt
  if (at === null || !Number.isFinite(at) || !Number.isFinite(reading.grid)) return null
  if (at > reading.at || at > now || now - at > staleMs) return null

  return at
}

export function createMonitor(options: Options) {
  const { site, staleMs, stateDirectory } = options
  const windows = { ...defaultWindows, ...options.windows }
  for (const value of Object.values(windows)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Invalid incident window')
  }

  // A legacy three-second LOSS_MS must not turn a zero crossing into an outage.
  windows.lossMs = Math.max(defaultWindows.lossMs, windows.lossMs)

  const local = new Intl.DateTimeFormat('en-US', {
    timeZone: options.timeZone,
    hour: 'numeric',
    minute: '2-digit',
  })

  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 })
  const path = join(stateDirectory, 'incidents.json')
  const state = load(path)

  function save() {
    // Commit the incident and corresponding pending delivery together.
    writeFileSync(path + '.tmp', JSON.stringify(state), { mode: 0o600 })
    renameSync(path + '.tmp', path)
  }

  // Partial confirmations require continuous observation. Start them over on restart.
  let recoveringFrom: number | null = null
  let lastMeter = -Infinity
  let online = false
  let run: { zero: boolean; since: number } | null = null

  let awaitingSource = state.started !== null
  let firstPoll: number | null = null
  let hasFreshData = false

  // After downtime a queued message may already be obsolete. Wait for evidence
  // supporting it, or let the opposite transition supersede it.
  function isCurrent(kind: 'data' | 'grid') {
    if (kind === 'grid') return run !== null && run.zero === (state.outage !== null)
    if (awaitingSource) return false
    return state.unavailableSince === null ? hasFreshData : !hasFreshData
  }

  const delivery = createDelivery(state.outbox, save, options.webhook, isCurrent)

  function openDataIncident(now: number) {
    const since = state.lastGood ?? state.started ?? now
    if (state.unavailableSince !== null || now - since < windows.unavailableMs) return false

    state.unavailableSince = since
    const context =
      state.lastGood === null
        ? 'No readings yet'
        : 'Last reading at ' + local.format(state.lastGood)

    delivery.enqueue('data', `${site} · Solar monitoring data unavailable · ${context}`)
    return true
  }

  function recoverData(at: number) {
    if (state.unavailableSince === null) return

    recoveringFrom ??= at
    if (at - recoveringFrom < windows.recoverMs) return

    const elapsed = duration(recoveringFrom - state.unavailableSince)
    delivery.enqueue(
      'data',
      `${site} · Solar monitoring restored at ${local.format(recoveringFrom)} · Data unavailable for ${elapsed}`,
    )

    state.unavailableSince = null
    recoveringFrom = null
  }

  function interruptGrid() {
    run = null
    if (state.outage) state.outage.interrupted = true
  }

  function restoreGrid(outage: Outage, since: number) {
    state.completed.push({ start: outage.start, end: since })
    state.completed = state.completed.slice(-256)
    state.outage = null

    const elapsed = duration(since - outage.start)
    const detail = outage.interrupted
      ? `${elapsed} between observations, coverage interrupted`
      : `Outage lasted ${elapsed}`

    delivery.enqueue('grid', `${site} · Grid restored at ${local.format(since)} · ${detail}`)
  }

  function checkGrid(reading: Reading, now: number) {
    const at = meterTime(reading, now, staleMs)
    if (at === null) return interruptGrid()
    if (at <= lastMeter) return

    // A new PV or SOC sample is not a new grid measurement. A missing
    // sweep or a gap outside the alignment tolerance breaks continuity.
    if (at - lastMeter > skewMs) interruptGrid()
    if (at - lastMeter > staleMs) online = false
    lastMeter = at

    // This installation draws a small amount even when nearly balanced.
    // Either sign establishes a connection. Never compare rounded kW.
    const zero = reading.grid === 0
    if (!run || run.zero !== zero) run = { zero, since: at }

    const elapsed = at - run.since
    if (!zero) {
      online = true
      if (state.outage && elapsed >= windows.restoreMs) restoreGrid(state.outage, run.since)
      return
    }

    if (state.outage) {
      state.outage.lastDown = at
      return
    }

    if (elapsed < windows.lossMs) return

    state.outage = { start: run.since, lastDown: at, interrupted: false }

    const socAt = reading.socAt ?? reading.at
    const soc = socAt <= now && now - socAt <= staleMs ? reading.soc : null
    const battery = soc === null ? '' : ` · Battery ${Math.round(soc)}%`

    delivery.enqueue('grid', `${site} · Grid outage at ${local.format(run.since)}${battery}`)
  }

  function observe(reading: Reading | null, now: number) {
    const firstTick = state.started === null
    state.started ??= now
    firstPoll ??= now

    const previous = state.lastGood
    const fresh = reading && reading.at <= now && now - reading.at <= staleMs
    const next = fresh && (previous === null || reading.at > previous) ? reading : null

    // A quick restart can return the exact last sample. It can initialize
    // the display, but must never advance an incident or recovery clock.
    if (awaitingSource && fresh && reading.at === previous && !state.outage) {
      const at = meterTime(reading, now, staleMs)
      if (at !== null && reading.grid !== 0) {
        lastMeter = at
        online = true
      }
    }

    // Don't report a stale pre-restart reading while the initial query is still running.
    const resumed = awaitingSource && (next !== null || now - firstPoll >= staleMs)
    if (resumed) awaitingSource = false

    // Missing polls can occur between collector flushes. A real gap breaks both
    // confirmations. Old rows never advance either clock.
    const gap = previous !== null && (next?.at ?? now) - previous > staleMs
    const lostCoverage = gap && (hasFreshData || state.outage?.interrupted === false)
    if (lostCoverage) {
      recoveringFrom = null
      online = false
      interruptGrid()
      hasFreshData = false
    }

    if (next) {
      state.lastGood = next.at
      hasFreshData = true
      recoverData(next.at)
      checkGrid(next, now)
    } else {
      const opened = !awaitingSource && openDataIncident(now)
      if (!firstTick && !lostCoverage && !opened && !resumed) return
    }

    save()
    delivery.flush()
  }

  function status(now: number): Grid {
    const { outage, unavailableSince, lastGood } = state
    const fresh = lastGood !== null && now - lastGood <= staleMs && now - lastMeter <= staleMs
    let grid: Grid['state'] = 'unknown'
    if (fresh && outage) grid = 'down'
    else if (fresh && online) grid = 'up'

    const outages = state.completed.filter(
      (interval) => interval.end !== null && interval.end > now - rangeSpec('30d').windowMs,
    )
    if (outage) outages.push({ start: outage.start, end: null })

    return {
      state: grid,
      since: outage?.start ?? null,
      lastDown: outage?.lastDown ?? null,
      unavailableSince,
      lastGood,
      outages,
    }
  }

  return { observe, status, close: delivery.close }
}
