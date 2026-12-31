import { createHash } from 'node:crypto'

import postgres from 'postgres'

import { clock, nextEvening } from './clock'
import type { Preview } from './preview'
import type { Training } from './profiles'
import type { Site } from './solar'

interface Entry {
  kind:
    | 'start'
    | 'history'
    | 'run'
    | 'failure'
    | 'preview'
    | 'snapshot'
    | 'forecast'
    | 'evaluation'
  source?: string
  data: unknown
}

// Give the scheduler one connection. Only append opens a writable transaction.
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

export async function append(day: string, entries: Entry[], before?: number) {
  const rows = entries.map((e) => [day, e.kind, e.source ?? '', JSON.stringify(e.data)])
  const deadline = before === undefined ? null : before / 1000
  return sql.begin('read write', async (tx) => {
    await tx`
      INSERT INTO public.predictions (delivery,kind,source,data)
      SELECT delivery::date,kind,source,data::jsonb
      FROM (VALUES ${tx(rows)}) AS p(delivery,kind,source,data)
      WHERE clock_timestamp() < coalesce(to_timestamp(${deadline}::float8), 'infinity')
      ON CONFLICT DO NOTHING
    `
  })
}

export async function records<T>(day: string, kind: Entry['kind']) {
  return sql<{ source: string; data: T; at: number }[]>`
    SELECT source,data,(extract(epoch from recorded_at)*1000)::float8 AS at
    FROM public.predictions WHERE delivery=${day} AND kind=${kind}
  `
}

// Match the private installation to its existing calibration before starting.
export async function loadSite() {
  const [row] = await sql<{ data: Omit<Site, 'id'> }[]>`
    SELECT data FROM public.predictions WHERE kind='site'
  `
  const site = row?.data
  if (
    !site ||
    ![site.latitude, site.longitude, site.dc_kw, site.azimuth, site.tilt, site.altitude].every(
      Number.isFinite,
    ) ||
    Math.abs(site.latitude) > 90 ||
    Math.abs(site.longitude) > 180 ||
    site.dc_kw <= 0 ||
    !Array.isArray(site.turbidity) ||
    site.turbidity.length !== 12 ||
    site.turbidity.some((x) => !Number.isFinite(x) || x <= 0)
  ) {
    throw new Error('Invalid prediction site')
  }
  const id = createHash('sha256')
    .update(JSON.stringify(site, Object.keys(site).sort()))
    .digest('hex')
  const [state] = await sql`
    SELECT EXISTS (SELECT FROM public.predictions WHERE kind='start') AS started,
      EXISTS (SELECT FROM public.predictions WHERE kind IN ('history','start') AND data->>'site' IS DISTINCT FROM ${id}) AS changed
  `
  if (state.changed) throw new Error('Calibration belongs to a different site')
  if (!state.started)
    await append(clock(nextEvening(Date.now())).day, [{ kind: 'start', data: { site: id } }])
  return { ...site, id }
}

export async function history(cutoff: number) {
  const rows = await sql<{ day: string }[]>`
    SELECT delivery::text AS day FROM public.predictions
    WHERE kind='history' AND recorded_at < to_timestamp(${cutoff / 1000})
      AND delivery < (to_timestamp(${cutoff / 1000}) AT TIME ZONE 'America/New_York')::date
    ORDER BY delivery DESC LIMIT 365
  `
  return rows.map((r) => r.day).reverse()
}

export async function training(days: string[]) {
  // Bound JSON decoding on the dashboard event loop.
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

export async function previews(day: string, before: number) {
  const rows = await sql<{ data: Preview }[]>`
    SELECT DISTINCT ON (data->>'model') data FROM public.predictions
    WHERE delivery=${day} AND kind='preview' AND recorded_at < to_timestamp(${before / 1000})
    ORDER BY data->>'model', recorded_at DESC
  `
  return rows.map((row) => row.data)
}

export async function pending(last: string) {
  const rows = await sql<{ day: string }[]>`
    SELECT d::date::text AS day
    FROM generate_series((SELECT min(delivery) FROM public.predictions WHERE kind='start')::timestamp,
      ${last}::timestamp, '1 day') d
    WHERE NOT EXISTS (SELECT FROM public.predictions WHERE delivery=d::date AND kind='evaluation')
    ORDER BY d DESC LIMIT 3
  `
  return rows.map((r) => r.day)
}
