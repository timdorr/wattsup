import { randomUUID } from 'node:crypto'

import postgres from 'postgres'

import { addDays, evening, minute } from './clock.ts'
import type { Replay } from './replay'
import type { Site } from './solar'
import type { Training } from './profiles'
import type { Settlement } from './evaluation'

type Kind =
  | 'site'
  | 'preview'
  | 'start'
  | 'run'
  | 'failure'
  | 'snapshot'
  | 'forecast'
  | 'history'
  | 'evaluation'

interface Entry {
  kind: Kind
  source?: string
  data: unknown
}

// Same dashboard PG settings, separate one-connection budget. Both write paths
// append immutable records only to the prediction table.
export function openStore() {
  const sql = postgres({
    max: 1,
    fetch_types: false,
    connect_timeout: 3,
    idle_timeout: 15,
    connection: {
      application_name: 'wattsup-predictions',
      default_transaction_read_only: true,
      statement_timeout: 5000,
      lock_timeout: 1000,
    },
  })

  async function append(day: string, entries: Entry[], before?: number) {
    const rows = entries.map((e) => [day, e.kind, e.source ?? '', JSON.stringify(e.data)])
    return sql.begin('read write', async (tx) => {
      const inserted = await tx`
        INSERT INTO public.predictions (delivery,kind,source,data)
        SELECT delivery::date,kind,source,data::jsonb
        FROM (VALUES ${tx(rows)}) AS p(delivery,kind,source,data)
        WHERE ${before ?? null}::float8 IS NULL OR clock_timestamp() < to_timestamp(${(before ?? 0) / 1000})
        ON CONFLICT DO NOTHING RETURNING kind
      `
      return inserted.length
    })
  }

  async function records<T>(day: string, kind: Kind) {
    const rows = await sql<{ source: string; data: T; at: number }[]>`
      SELECT source,data,(extract(epoch from recorded_at)*1000)::float8 AS at
      FROM public.predictions WHERE delivery=${day} AND kind=${kind}
    `
    return rows
  }

  async function site() {
    const [row] = await sql<{ data: Site }[]>`
      SELECT data FROM public.predictions WHERE kind = 'site'
    `
    return row?.data
  }

  async function checkSite(id: string, seeding = false) {
    const [row] = await sql`
      SELECT EXISTS (SELECT FROM public.predictions WHERE kind='start') AS started,
        EXISTS (SELECT FROM public.predictions WHERE kind IN ('history','start') AND data->>'site' IS DISTINCT FROM ${id}) AS changed
    `
    if (row.changed || (seeding && row.started))
      throw new Error('Incompatible prediction state')
  }

  async function history(cutoff: number) {
    // Keep large JSON reads off the event loop in small batches.
    const rows = await sql<{ day: string }[]>`
      SELECT delivery::text AS day FROM public.predictions
      WHERE kind='history' AND recorded_at<to_timestamp(${cutoff / 1000})
        AND delivery< (to_timestamp(${cutoff / 1000}) AT TIME ZONE 'America/New_York')::date
      ORDER BY delivery DESC LIMIT 365
    `
    return rows.map((r) => r.day).reverse()
  }

  async function training(days: string[]) {
    const result: Training[] = []
    for (let i = 0; i < days.length; i += 10) {
      const batch = days.slice(i, i + 10)
      const rows = await sql<{ input: Training }[]>`
        SELECT data->'input' AS input FROM public.predictions
        WHERE kind='history' AND delivery IN ${sql(batch)} ORDER BY delivery
      `
      if (rows.length !== batch.length) throw new Error('Incomplete frozen history')
      for (const r of rows) result.push(r.input)
    }
    return result
  }

  async function pending(last: string) {
    const rows = await sql<{ day: string }[]>`
      SELECT d::date::text AS day
      FROM generate_series((SELECT min(delivery) FROM public.predictions WHERE kind='start')::timestamp,
        ${last}::timestamp, '1 day') d
      WHERE NOT EXISTS (SELECT FROM public.predictions WHERE delivery=d::date AND kind='evaluation')
      ORDER BY d DESC LIMIT 3
    `
    return rows.map((r) => r.day)
  }

  // An evaluation uses the same key whether replayed or live. Never create
  // fake issue rows or extend the calibration history on import.
  async function backfill(rows: AsyncIterable<Replay>, apply = false) {
    const batch = randomUUID()
    return sql.begin(apply ? 'read write' : 'read only', async (tx) => {
      const [state] = await tx`
        SELECT min(delivery)::text AS first, min(data->>'site') AS site, (extract(epoch from now())*1000)::float8 AS now
        FROM public.predictions WHERE kind='start'
      `
      if (!state?.first || !state.site) throw new Error('Missing scheduler boundary')
      const existing = await tx<{ day: string }[]>`
        SELECT DISTINCT delivery::text AS day FROM public.predictions
        WHERE kind NOT IN ('history', 'site') AND delivery < ${state.first}
      `
      const taken = new Set(existing.map((row) => row.day))
      const result = { batch, existing: 0, eligible: 0, inserted: 0, skipped: 0 }
      let previous = ''
      for await (const { day, data } of rows) {
        if (
          !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
          day <= previous ||
          day >= state.first ||
          data.site !== state.site ||
          data.score.day !== day ||
          evening(day) + 10 * minute >= state.now ||
          data.replay?.cutoff !== evening(addDays(day, -1)) - 5 * minute
        )
          throw new Error('Invalid replay boundary')
        previous = day
        if (
          !Object.values(data.replay.predictions).some(
            (p) => p.status === 'ready' || p.status === 'provisional',
          )
        ) {
          result.skipped++
          continue
        }
        if (taken.has(day)) {
          result.existing++
          continue
        }
        result.eligible++
        if (!apply) continue
        const added = await tx`
          INSERT INTO public.predictions(delivery,kind,source,data)
          SELECT ${day}::date,'evaluation','',${JSON.stringify({ ...data, batch })}::text::jsonb
          WHERE (${day}::date + time '23:00') AT TIME ZONE 'America/New_York' < now() - interval '10 minutes'
            AND NOT EXISTS (SELECT FROM public.predictions WHERE delivery=${day} AND kind NOT IN ('history','site'))
          ON CONFLICT DO NOTHING RETURNING delivery
        `
        if (!added.length) throw new Error('Historical input changed during import')
        result.inserted++
      }
      return result
    })
  }

  // Prospective comparisons stay independent of archived decisions shown on the page.
  async function report(day?: string) {
    const rows = await sql<{ score: Settlement }[]>`
      SELECT data->'score' AS score FROM public.predictions
      WHERE kind='evaluation' AND NOT (data ? 'replay') AND (${day ?? null}::date IS NULL OR delivery=${day ?? null}::date) AND (delivery + time '23:00') AT TIME ZONE 'America/New_York' < now()
      ORDER BY delivery
    `
    return rows.map((r) => r.score)
  }

  return {
    append,
    backfill,
    records,
    site,
    checkSite,
    history,
    training,
    pending,
    report,
    close: () => sql.end({ timeout: 2 }),
  }
}
export type Store = ReturnType<typeof openStore>
