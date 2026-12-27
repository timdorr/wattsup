import { setTimeout as wait } from 'node:timers/promises'

import postgres from 'postgres'

import { powerChannels, type Bucket, type Reading, type RecentPower } from '../app/model'
import { predictionRange, rangeSpec, type RangeKey } from '../app/ranges'

import { openArchive } from './archive'
import { maxGap } from './batteryEnergy'
import { archiveStart, compactHour, createHistory, hotStart } from './history'
import { type Metric, readings, recentPower, skewMs } from './measurements'
import { watchOvernight } from './overnight'
import { telemetryRegisters, touRegisters, type Site } from './site'

const pageMs = 10 * 60_000
const hour = 3_600_000
const liveWindow = 12_000

type Window = { from: number; until: number }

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

  async function query(load: (client: typeof sql) => Promise<Metric[]>) {
    const client = sql
    // Server-side timeouts alone cannot detect a stalled network connection.
    const watchdog = setTimeout(() => {
      if (client !== sql) return

      sql = connect(databaseUrl)
      void client.end({ timeout: 0 })
    }, 3000)

    try {
      return await load(client)
    } finally {
      clearTimeout(watchdog)
    }
  }

  return { query, close: () => sql.end({ timeout: 0 }) }
}

export function createSource(site: Site, databaseUrl: string, stateDirectory: string) {
  // A stalled archive or settings read must never reset the live connection.
  const live = reader(databaseUrl)
  const backfill = reader(databaseUrl)
  const registers = telemetryRegisters(site)
  const cache = openArchive(stateDirectory, site, databaseUrl)
  const history = createHistory(site.timeZone)

  let startup: Window | undefined
  let repair: Window | undefined
  let newest: number | undefined
  let power: RecentPower = {}
  let cutoff = -Infinity
  let busy = false
  let stopped = false

  async function load(connection: typeof live, from: number, until: number) {
    // Exclude optional measurements before applying the history page budget.
    const rows = await connection.query(
      (sql) => sql<Metric[]>`
        SELECT time, device_id, register_address, value
        FROM public.metrics
        WHERE time >= ${new Date(from - skewMs)} AND time < ${new Date(until)}
          AND register_address IN ${sql(registers)}
        ORDER BY time
        LIMIT 30001
      `,
    )

    if (rows.length > 30000) throw new Error('Telemetry window exceeds row budget')
    return readings(site, rows, from)
  }

  const mapping = site.battery.gridCharging?.tou
  const settings = mapping && reader(databaseUrl)
  const overnight =
    settings &&
    watchOvernight(mapping, (now) =>
      settings.query(
        (sql) => sql<Metric[]>`
          SELECT DISTINCT ON (register_address, device_id)
            time, device_id, register_address, value
          FROM public.metrics
          WHERE register_address IN ${sql(touRegisters(mapping))}
            AND device_id IN ${sql(mapping.devices)}
            AND time > ${new Date(now - mapping.maxAgeSeconds * 1000)}
            AND time <= ${new Date(now)}
          ORDER BY register_address, device_id, time DESC
        `,
      ),
    )

  // During a restart the latest valid total may predate the live query.
  // Reuse the existing newest-first history load for display only.
  function restorePower(rows: Reading[] | Bucket[]) {
    if (powerChannels.every((key) => power[key])) return
    power = recentPower(rows, power)
  }

  async function save(buckets: Bucket[]) {
    const start = buckets[0].at
    if (newest === undefined || newest < start + hour) return

    try {
      await cache.save(start, buckets)
    } catch {
      // Cache writes do not govern the availability of measurements.
      console.warn('Could not store history cache')
    }
  }

  async function olderHour(start: number, refresh: boolean) {
    const saved = !refresh && (await cache.read(start))
    if (saved) {
      restorePower(saved)
      history.archive(saved)
      return
    }

    const rows: Reading[] = []
    for (let time = start; time < start + hour; time += pageMs) {
      if (stopped) return
      rows.push(...(await load(backfill, time, time + pageMs)))
      await wait(10)
    }

    restorePower(rows)
    const buckets = compactHour(rows, start)
    history.archive(buckets)
    await save(buckets)
  }

  // One serial worker fills the shared cache newest-first. A collector
  // catch-up takes priority over older pages. No request can start a query.
  async function fill() {
    busy = true
    try {
      while (!stopped) {
        const job = repair ?? startup
        if (!job || job.until <= job.from) break

        const end = job.until
        let start: number

        if (end <= cutoff) {
          start = Math.floor((end - 1) / hour) * hour
          await olderHour(start, job === repair)
        } else {
          start = Math.max(job.from, cutoff, end - pageMs)
          const rows = await load(backfill, start, end)
          restorePower(rows)
          history.record(rows)
          await wait(10)
        }

        job.until = start
        if (job === repair && start <= job.from) repair = undefined
      }
    } catch {
      if (!stopped) console.warn('Telemetry history unavailable, will retry')
    } finally {
      busy = false
    }
  }

  async function poll(now: number) {
    const start = Math.floor((now - liveWindow) / 1000) * 1000
    const batch = await load(live, start, now)

    power = recentPower(batch, power)
    history.record(batch)

    if (cutoff !== hotStart(now)) {
      cutoff = hotStart(now)
      const expired = history.expire(now)
      if (!busy) {
        for (const buckets of expired) void save(buckets)
      }

      void cache.trim(now).catch(() => console.warn('Could not prune history cache'))
    }

    const latest = batch.at(-1)
    if (!startup) {
      startup = { from: archiveStart(now), until: start + liveWindow }
    } else if (latest && (newest === undefined || latest.at - newest > liveWindow)) {
      const from = (newest ?? startup.until) - maxGap

      // The Pi drains oldest-first. Once live data resumes the missed span
      // is safe to read again, even if it previously looked empty on disk.
      repair = {
        from: Math.max(archiveStart(now), Math.min(from, repair?.from ?? Infinity)),
        until: start + liveWindow,
      }
    }

    if (!busy && (repair || startup.until > startup.from)) void fill()
    if (!latest || (newest !== undefined && latest.at <= newest)) return []

    // A flush can contain a brief return to nonzero watts between two
    // zeroes. Pass every new frame in order, but never replay the initial
    // lookback or a historical catch-up. The sampler also checks freshness.
    const previous = newest
    newest = latest.at
    if (previous === undefined || latest.at - previous > liveWindow) return [latest]

    return batch.filter((row) => row.at > previous)
  }

  function summary(now: number, key: RangeKey) {
    // Both jobs advance backwards. A window is ready once both have passed its start.
    const pendingUntil = Math.max(startup?.until ?? Infinity, repair?.until ?? -Infinity)

    return {
      ...history.summary(now, key),
      recentPower: power,
      historyLoading: pendingUntil > now - rangeSpec(key).windowMs,
      predictionLoading: pendingUntil > now - rangeSpec(predictionRange(key)).windowMs,
    }
  }

  async function close() {
    stopped = true
    overnight?.close()
    await Promise.all([live.close(), backfill.close(), settings?.close()])
  }

  return {
    poll,
    overnight: overnight?.current,
    summary,
    observation: history.observation,
    session: history.session,
    close,
  }
}
