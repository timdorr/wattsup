import type { EventEmitter } from 'node:events'

import { powerChannels, type Reading, type Snapshot } from '../app/model'
import { defaultRange, predictionRange, rangeSpec, type RangeKey } from '../app/ranges'

import * as events from './events'
import { createMonitor, defaultWindows } from './incidents'
import { watchOvernight } from './overnight'
import { createSource } from './postgres'
import { createPredictor } from './prediction'
import { readSite, weatherUrl as windy } from './site'

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error('Missing ' + name)
  return value
}

const site = readSite(required('SITE_FILE'))
const stateDirectory = required('STATE_DIRECTORY')
const database = required('DATABASE_URL')
const staleMs = Number(process.env.STALE_MS ?? 8000)
if (!Number.isSafeInteger(staleMs) || staleMs <= 0) throw new Error('Invalid STALE_MS')

const { timeZone, thresholds, chartGapMs, battery } = site

// Vite can replace the entire server graph without calling hot.dispose.
// Retire its sampler before opening the same incident file in the new graph.
const devProcess: EventEmitter | undefined = import.meta.hot && process
devProcess?.emit('wattsup:reload')

const monitor = createMonitor({
  site: process.env.SITE_NAME ?? 'Home',
  timeZone,
  staleMs,
  stateDirectory,
  webhook: process.env.DELIVERY === 'live' ? required('SLACK_WEBHOOK_URL') : undefined,
  windows: {
    lossMs: Number(process.env.LOSS_MS ?? defaultWindows.lossMs),
    restoreMs: Number(process.env.RESTORE_MS ?? defaultWindows.restoreMs),
    unavailableMs: Number(process.env.UNAVAILABLE_MS ?? defaultWindows.unavailableMs),
    recoverMs: Number(process.env.RECOVER_MS ?? defaultWindows.recoverMs),
  },
})

const source = createSource(site, database, stateDirectory)
const mapping = battery.gridCharging?.tou
const settings = mapping && watchOvernight(mapping, source.configuration)
const predict = createPredictor(timeZone, battery, source.session)

export const weatherUrl = windy(site.weather)
export const { observation } = source

let reading: Reading | null = null
let complete: Reading | null = null
let batteryFrame: Reading | null = null
const summaries = new Map<RangeKey, ReturnType<typeof source.summary>>()
let polling = false
let failed = false
let closed = false

function hasPower(row: Reading) {
  return powerChannels.some((channel) => row[channel] !== null)
}

export function current() {
  const now = Date.now()

  // One Modbus retry can briefly leave only SOC aligned. Keep a coherent
  // frame for its original lifetime, never move its timestamp forward.
  const hold = complete && now - complete.at <= staleMs && reading && !hasPower(reading)

  // A held power frame must not hide a newer SOC or extend its lifetime.
  const socAt = reading?.socAt ?? reading?.at
  const isFresh = socAt !== undefined && now - socAt <= staleMs
  const freshSoc = isFresh ? (reading?.soc ?? null) : null
  const latest = hold && complete ? { ...complete, soc: freshSoc, socAt } : reading

  return { reading: latest, now, staleMs, grid: monitor.status(now), freshSoc }
}

export function snapshot(range: RangeKey = defaultRange): Snapshot {
  const { freshSoc, ...live } = current()

  let summary = summaries.get(range)
  if (!summary) {
    summary = source.summary(live.now, range)
    summaries.set(range, summary)
  }

  const { batteryEnergy, predictionLoading, ...history } = summary
  const soc = predictionLoading ? null : freshSoc
  const windowMs = rangeSpec(predictionRange(range)).windowMs
  const overnight = settings?.current(live.now)

  // A partial sweep can omit battery power for a few seconds. Keep the
  // previous frame's actual power timestamps so the predictor can age it.
  const frame =
    overnight && live.reading?.battery === null && batteryFrame
      ? { ...batteryFrame, soc, socAt: live.reading.socAt ?? live.reading.at }
      : live.reading
  const prediction = predict({
    ...live,
    reading: frame,
    soc,
    batteryEnergy,
    windowMs,
    overnight,
  })

  return {
    ...live,
    range,
    timeZone,
    thresholds,
    chartGapMs,
    overnight,
    prediction,
    ...history,
  }
}

async function poll() {
  polling = true
  let rows: Reading[] = []

  try {
    rows = await source.poll(Date.now())
    if (failed) console.info('Telemetry query recovered')
    failed = false
  } catch {
    if (!failed) console.warn('Telemetry query failed')
    failed = true
  } finally {
    polling = false
  }

  if (closed) return

  summaries.clear()
  const now = Date.now()

  for (const row of rows) {
    if (row.at > now || now - row.at > staleMs) continue
    if (reading && row.at <= reading.at) continue
    if (!reading && row.at < (monitor.status(now).lastGood ?? 0)) continue

    reading = row
    if (row.battery !== null) batteryFrame = row

    if (hasPower(row)) {
      const partial = row.soc === null || powerChannels.some((key) => row[key] === null)
      complete = partial ? null : row
    }

    monitor.observe(row, now)
  }

  events.publish(snapshot)
}

// A blocked database must not stop aging or incident evaluation.
function tick() {
  monitor.observe(null, Date.now())
  if (!polling) return void poll()

  summaries.clear()
  events.publish(snapshot)
}

// Waypoint imports API routes at server startup, even with no viewers.
const timer = setInterval(tick, 1000)
void poll()

function stop() {
  closed = true
  clearInterval(timer)
  settings?.close()
  events.close()
  monitor.close()
  process.off('SIGTERM', stop)
  process.off('SIGINT', stop)
  devProcess?.off('wattsup:reload', stop)
  return source.close()
}

process.once('SIGTERM', stop)
process.once('SIGINT', stop)
devProcess?.once('wattsup:reload', stop)
import.meta.hot?.dispose(stop)
