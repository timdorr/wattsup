import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Grid, Reading } from '../model.ts'
import { rangeSpec } from '../ranges.ts'

import { createDelivery, type Outbox } from './delivery.ts'
import { skewMs } from './measurements.ts'
import type { Site } from './site.ts'

const meterPauseMs = 5000

export const defaultWindows = {
  lossMs: 3_000,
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
  exchange?: Site['exchange']
  windows?: Partial<typeof defaultWindows>
}

interface State {
  started: number | null
  lastGood: number | null
  unavailableSince: number | null
  outage: { start: number; lastDown: number; interrupted: boolean } | null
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

// A positive-only fallback for a verified utility meter. Its evidence is
// local to this process and can never open or resolve an outage.
function exchangeEvidence({ exchange, staleMs }: Options) {
  let lastMeter = -Infinity
  let confirmed = -Infinity
  let direction = 0
  let sustainedMs = 0
  let paused = false

  function reset() {
    confirmed = -Infinity
    direction = 0
  }

  function observe(reading: Reading, now: number) {
    if (!exchange) return false

    if (reading.grid === null) {
      paused = true
      return false
    }

    const at = reading.gridAt === undefined ? reading.at : reading.gridAt
    if (
      !Number.isFinite(reading.grid) ||
      at === null ||
      !Number.isFinite(at) ||
      at > now ||
      now - at > staleMs
    ) {
      direction = 0
      return false
    }

    const meaningful = Math.abs(reading.grid) >= exchange.minimumW
    if (at <= lastMeter) return meaningful

    const elapsed = at - lastMeter
    if (elapsed > staleMs) reset()

    // Start Online on the first fresh nonzero meter sample, even below
    // the noise threshold. A gap or an expired hold never re-arms this.
    if (lastMeter === -Infinity && reading.grid !== 0) confirmed = at

    // Pause a pending run through brief missing sweeps. Only consecutive
    // real meter observations contribute time or renew an inference.
    const sign = meaningful ? Math.sign(reading.grid) : 0
    if (!sign || sign !== direction || elapsed > meterPauseMs) {
      sustainedMs = 0
    } else if (!paused && elapsed <= skewMs) {
      sustainedMs += elapsed
      if (sustainedMs >= exchange.confirmMs) confirmed = at
    }

    direction = sign
    lastMeter = at
    paused = false
    return meaningful
  }

  function online(now: number) {
    return exchange && now - lastMeter <= staleMs && now - confirmed <= exchange.holdMs
  }

  return { observe, reset, online }
}

export function createMonitor(options: Options) {
  const { site, staleMs, stateDirectory } = options
  const windows = { ...defaultWindows, ...options.windows }
  for (const value of Object.values(windows)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Invalid incident window')
  }

  const local = new Intl.DateTimeFormat('en-US', {
    timeZone: options.timeZone,
    hour: 'numeric',
    minute: '2-digit',
  })

  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 })
  const path = join(stateDirectory, 'incidents.json')
  const state = load(path)
  const exchange = exchangeEvidence(options)

  function save() {
    // Commit the incident and corresponding pending delivery together.
    writeFileSync(path + '.tmp', JSON.stringify(state), { mode: 0o600 })
    renameSync(path + '.tmp', path)
  }

  // Partial confirmations require continuous observation. Start them over on restart.
  let recoveringFrom: number | null = null
  let utility: 'up' | 'down' | null = null
  let utilitySince = 0
  let backup = false

  let awaitingSource = state.started !== null
  let firstPoll: number | null = null
  let hasFreshData = false

  // After downtime a queued message may already be obsolete. Wait for evidence
  // supporting it, or let the opposite transition supersede it.
  function isCurrent(kind: 'data' | 'grid') {
    if (kind === 'grid') return utility === (state.outage ? 'down' : 'up')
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

  function observeMeter(reading: Reading, now: number) {
    const flowing = exchange.observe(reading, now)
    if (reading.utility || reading.backup || state.outage) exchange.reset()

    return flowing
  }

  function checkGrid(reading: Reading, now: number) {
    const flowing = observeMeter(reading, now)
    const signal = reading.utility
    const outage = state.outage
    const conflict = (signal === 'down' && flowing) || (signal === 'up' && reading.backup)
    const verified = !conflict && (signal === 'up' || signal === 'down') ? signal : null
    if (utility !== verified) {
      utility = verified
      utilitySince = reading.at
    }

    backup = reading.backup && utility === 'down'
    if (!utility) {
      if (outage) outage.interrupted = true
      return
    }

    const elapsed = reading.at - utilitySince
    if (utility === 'down') {
      if (outage) {
        outage.lastDown = reading.at
        return
      }

      if (elapsed < windows.lossMs) return

      state.outage = { start: utilitySince, lastDown: reading.at, interrupted: false }
      const battery = reading.soc === null ? '' : ' · Battery ' + Math.round(reading.soc) + '%'

      delivery.enqueue(
        'grid',
        `${site} · Grid outage at ${local.format(utilitySince)}${battery}`,
      )
      return
    }

    if (!outage || elapsed < windows.restoreMs) return

    state.completed.push({ start: outage.start, end: utilitySince })
    state.completed = state.completed.slice(-256)
    state.outage = null

    const elapsedTime = duration(utilitySince - outage.start)
    const detail = outage.interrupted
      ? `${elapsedTime} between observations, coverage interrupted`
      : `Outage lasted ${elapsedTime}`

    delivery.enqueue(
      'grid',
      `${site} · Grid restored at ${local.format(utilitySince)} · ${detail}`,
    )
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
    if (awaitingSource && fresh && reading.at === previous) observeMeter(reading, now)

    // Don't report a stale pre-restart reading while the initial query is still running.
    const resumed = awaitingSource && (next !== null || now - firstPoll >= staleMs)
    if (resumed) awaitingSource = false

    // Missing polls can occur between collector flushes. A real gap breaks both
    // confirmations. Old rows never advance either clock.
    const gap = previous !== null && (next?.at ?? now) - previous > staleMs
    const lostCoverage = gap && (hasFreshData || state.outage?.interrupted === false)
    if (lostCoverage) {
      recoveringFrom = null
      utility = null
      exchange.reset()
      hasFreshData = false
      if (state.outage) state.outage.interrupted = true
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
    const fresh = lastGood !== null && now - lastGood <= staleMs
    let grid: Grid['state'] = 'unknown'
    let evidence: Grid['evidence'] = 'unknown'
    if (fresh && utility) {
      if (outage) grid = 'down'
      else if (utility === 'up') grid = 'up'
      if (grid !== 'unknown') evidence = 'verified'
    } else if (fresh && !outage && exchange.online(now)) {
      grid = 'up'
      evidence = 'inferred'
    }

    const outages = state.completed.filter(
      (interval) => interval.end !== null && interval.end > now - rangeSpec('30d').windowMs,
    )
    if (outage) outages.push({ start: outage.start, end: null })

    return {
      state: grid,
      evidence,
      since: outage?.start ?? null,
      lastDown: outage?.lastDown ?? null,
      backup: grid === 'down' && backup,
      unavailableSince,
      lastGood,
      outages,
    }
  }

  return { observe, status, close: delivery.close }
}
