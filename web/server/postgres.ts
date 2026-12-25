import { setTimeout as wait } from 'node:timers/promises'

import postgres from 'postgres'

import { windowMs } from '../model.ts'

import { createHistory, midnight, maxGap } from './history.ts'
import { type Metric, readings, skewMs } from './measurements.ts'
import type { Site } from './site.ts'

const minute = 60_000
const liveWindow = 12_000

function connect(databaseUrl: string) {
  const options = {
    max: 2,
    // Only scalar values are used. Skip the separate catalog query, whose
    // promise is internal to the driver and cannot be caught on disconnect.
    fetch_types: false,
    connect_timeout: 2,
    backoff: () => 0.5,
    connection: {
      application_name: 'wattsup-web',
      default_transaction_read_only: true,
      statement_timeout: 1500,
    },
  }

  if (databaseUrl === 'local') {
    return postgres({
      ...options,
      host: '/var/run/postgresql',
      database: 'wattsup',
      user: 'wattsup-web',
    })
  }

  try {
    return postgres(databaseUrl, options)
  } catch {
    // Invalid URL errors otherwise include the original connection string.
    throw new Error('Invalid database configuration')
  }
}

export function createSource(site: Site, databaseUrl: string) {
  let sql = connect(databaseUrl)

  async function load(from: number, until: number) {
    const client = sql
    // Server-side timeouts alone cannot detect a stalled network connection.
    const watchdog = setTimeout(() => {
      if (client !== sql) return

      sql = connect(databaseUrl)
      void client.end({ timeout: 0 })
    }, 3000)

    try {
      const rows = await client<Metric[]>`
        SELECT time, device_id, register_address, value
        FROM public.metrics
        WHERE time >= ${new Date(from - skewMs)} AND time < ${new Date(until)}
        ORDER BY time
        LIMIT 30001
      `

      if (rows.length > 30000) throw new Error('Telemetry window exceeds row budget')

      return rows
    } finally {
      clearTimeout(watchdog)
    }
  }

  const source = telemetry(site, load)

  async function close() {
    source.stop()
    await sql.end({ timeout: 0 })
  }

  return { poll: source.poll, summary: source.summary, close }
}

type Load = (from: number, until: number) => Promise<Metric[]>

export function telemetry(site: Site, load: Load) {
  const history = createHistory(site.timeZone)
  let newest: number | undefined
  let repairFrom = Infinity
  let repairUntil = -Infinity
  let repairing = false
  let stopped = false

  // Catch up newest-first on a separate connection. A failed window stays
  // pending for the next successful live poll. Never emit alerts from this path.
  async function repair() {
    repairing = true

    try {
      while (!stopped && repairUntil > repairFrom) {
        const end = repairUntil
        const start = Math.max(repairFrom, end - 10 * minute)
        const rows = await load(start, end)

        history.record(readings(site, rows, start))
        if (end === repairUntil) repairUntil = start

        await wait(50)
      }
    } catch {
      if (!stopped) console.warn('Telemetry history unavailable, will retry')
    } finally {
      repairing = false
    }
  }

  async function poll(now: number) {
    const start = Math.floor((now - liveWindow) / 1000) * 1000
    const rows = await load(start, now)
    const batch = readings(site, rows, start)
    history.record(batch)

    // On startup load both the chart and the whole local day. The Pi drains
    // its queue oldest-first, so revisit the missed span when live data resumes.
    const latest = batch.at(-1)
    const firstLoad = repairUntil === -Infinity
    const resumed = latest && (newest === undefined || latest.at - newest > liveWindow)

    if (firstLoad || resumed) {
      const oldest = Math.min(midnight(now, site.timeZone), now - windowMs) - maxGap
      const from = (newest ?? oldest) - maxGap
      const pending = repairUntil > repairFrom ? repairFrom : Infinity

      repairFrom = Math.max(oldest, Math.min(from, pending))
      repairUntil = start + liveWindow
    }

    if (!repairing && repairUntil > repairFrom) void repair()
    if (!latest || (newest !== undefined && latest.at <= newest)) return []

    newest = latest.at
    return [latest]
  }

  return {
    poll,
    summary: history.summary,
    stop() {
      stopped = true
    },
  }
}
