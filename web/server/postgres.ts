import { setTimeout as wait } from 'node:timers/promises'

import postgres from 'postgres'

import { powerChannels, type Bucket, type Reading, type RecentPower } from '../model.ts'
import {
  defaultRange,
  predictionRange,
  rangeOptions,
  rangeSpec,
  type RangeKey,
} from '../ranges.ts'

import { openArchive } from './archive.ts'
import { maxGap } from './batteryEnergy.ts'
import { archiveStart, compactHour, createHistory, hotStart } from './history.ts'
import { type Metric, readings, recentPower, skewMs } from './measurements.ts'
import type { Site } from './site.ts'

const minute = 60_000
const hour = 60 * minute
const liveWindow = 12_000

function connect(databaseUrl: string) {
  const options = {
    max: 1,
    prepare: false,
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

function reader(databaseUrl: string) {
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

  return { load, close: () => sql.end({ timeout: 0 }) }
}

export function createSource(site: Site, databaseUrl: string, stateDirectory: string) {
  // A stalled archive read must never reset the live connection.
  const live = reader(databaseUrl)
  const history = reader(databaseUrl)
  const cache = openArchive(stateDirectory, site, databaseUrl)
  const source = telemetry(site, live.load, history.load, cache)

  async function close() {
    source.stop()
    await Promise.all([live.close(), history.close()])
  }

  return { poll: source.poll, summary: source.summary, observation: source.observation, close }
}

type Load = (from: number, until: number) => Promise<Metric[]>
type Window = { from: number; until: number }

export function telemetry(
  site: Site,
  pollLive: Load,
  load: Load = pollLive,
  cache?: ReturnType<typeof openArchive>,
) {
  const history = createHistory(site.timeZone)
  const startup = { from: 0, until: 0 }
  const pending = new Set(rangeOptions)
  let started: number | undefined
  let newest: number | undefined
  let power: RecentPower = {}
  let cutoff = -Infinity
  let repair: Window | undefined
  let busy = false
  let stopped = false

  // During a restart the latest valid total may predate the live query.
  // Reuse the existing newest-first history load for display only.
  function restorePower(rows: Reading[] | Bucket[]) {
    if (powerChannels.every((key) => power[key])) return
    power = recentPower(rows, power)
  }

  async function page(start: number, end: number) {
    const rows = await load(start, end)
    return readings(site, rows, start)
  }

  async function save(buckets: Bucket[]) {
    const start = buckets[0].at
    if (newest === undefined || newest < start + hour) return

    try {
      await cache?.save(start, buckets)
    } catch {
      // Cache writes do not govern the availability of measurements.
      console.warn('Could not store history cache')
    }
  }

  async function olderHour(start: number, refresh: boolean) {
    const saved = !refresh && (await cache?.read(start))
    if (saved) {
      restorePower(saved)
      history.archive(saved)
      return
    }

    const rows: Reading[] = []
    for (let time = start; time < start + hour; time += 10 * minute) {
      if (stopped) return
      rows.push(...(await page(time, time + 10 * minute)))
      await wait(10)
    }

    restorePower(rows)
    const buckets = compactHour(rows, start)
    history.archive(buckets)
    await save(buckets)
  }

  function progress(now: number) {
    for (const key of pending) {
      if (startup.until > now - rangeSpec(key).windowMs) continue

      pending.delete(key)
      if (cache && started !== undefined) {
        console.info('History ready', key, Math.round(performance.now() - started), 'ms')
      }
    }
  }

  // One serial worker fills the shared cache newest-first. A collector
  // catch-up takes priority over older pages. No request can start a query.
  async function fill(now: number) {
    busy = true
    try {
      while (!stopped) {
        const job = repair ?? startup
        if (job.until <= job.from) break
        const end = job.until
        let start: number

        if (end <= cutoff) {
          start = Math.floor((end - 1) / hour) * hour
          await olderHour(start, job === repair)
        } else {
          start = Math.max(job.from, cutoff, end - 10 * minute)
          const rows = await page(start, end)
          restorePower(rows)
          history.record(rows)
          await wait(10)
        }

        job.until = start
        if (job === repair && start <= job.from) repair = undefined
        if (job === startup) progress(now)
      }
    } catch {
      if (!stopped) console.warn('Telemetry history unavailable, will retry')
    } finally {
      busy = false
    }
  }

  async function poll(now: number) {
    const start = Math.floor((now - liveWindow) / 1000) * 1000
    const rows = await pollLive(start, now)
    const batch = readings(site, rows, start)

    power = recentPower(batch, power)
    history.record(batch)

    if (cutoff !== hotStart(now)) {
      cutoff = hotStart(now)
      const expired = history.expire(now)
      if (!busy) {
        for (const buckets of expired) void save(buckets)
      }

      void cache?.trim(now).catch(() => console.warn('Could not prune history cache'))
    }

    const latest = batch.at(-1)
    if (started === undefined) {
      started = performance.now()
      startup.from = archiveStart(now)
      startup.until = start + liveWindow
    } else if (latest && (newest === undefined || latest.at - newest > liveWindow)) {
      const from = (newest ?? startup.until) - maxGap

      // The Pi drains oldest-first. Once live data resumes the missed span
      // is safe to read again, even if it previously looked empty on disk.
      repair = {
        from: Math.max(archiveStart(now), Math.min(from, repair?.from ?? Infinity)),
        until: start + liveWindow,
      }
    }

    if (!busy && (repair || startup.until > startup.from)) void fill(now)
    if (!latest || (newest !== undefined && latest.at <= newest)) return []

    // A flush can contain a brief return to nonzero watts between two
    // zeroes. Pass every new frame in order, but never replay the initial
    // lookback or a historical catch-up. The sampler also checks freshness.
    const previous = newest
    newest = latest.at
    if (previous === undefined || latest.at - previous > liveWindow) return [latest]

    return batch.filter((row) => row.at > previous)
  }

  function summary(now: number, key: RangeKey = defaultRange) {
    function loading(range: RangeKey) {
      return (
        pending.has(range) ||
        (repair !== undefined && repair.until > now - rangeSpec(range).windowMs)
      )
    }

    return {
      ...history.summary(now, key),
      recentPower: power,
      historyLoading: loading(key),
      predictionLoading: loading(predictionRange(key)),
    }
  }

  return {
    poll,
    summary,
    observation: history.observation,
    stop() {
      stopped = true
    },
  }
}
