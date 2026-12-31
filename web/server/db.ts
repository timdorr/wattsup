import postgres from 'postgres'

import { maxGapMs } from '../app/freshness'
import { timeZone } from '../app/time'

// Positive values mean battery discharge and grid import.
export interface Power {
  solar: number
  home: number
  battery: number
  grid: number
}

export interface Frame extends Power {
  at: number
  soc: number
}

export interface Point extends Frame {
  min?: Power
  max?: Power
}

export type Channel = keyof Power | 'soc'

export type Latest = Partial<Record<Channel, { value: number; at: number }>>

export interface Outage {
  start: number
  lastDown: number
  end: number | null
}

export interface TodaySlot {
  at: number
  hours: number
  solar: number
  home: number
  imported: number
  exported: number
}

export type Schedule =
  | { state: 'unavailable' | 'stale' }
  | {
      state: 'ready'
      observedAt: number
      targetSoc: number
      permitted: boolean
      startsAt: number
      endsAt: number
    }

const sql = postgres({
  max: 4,
  fetch_types: false,
  connect_timeout: 2,
  backoff: () => 0.5,
  connection: {
    application_name: 'wattsup-web',
    default_transaction_read_only: true,
    statement_timeout: 5000,
  },
  types: {
    date: {
      to: 1184,
      from: [1184],
      serialize: (at: number) => new Date(at).toISOString(),
      parse: (text: string) => Date.parse(text),
    },
  },
})

export async function latest(): Promise<Latest> {
  // A power total is only as fresh as its oldest input. SOC is shared across inverters.
  const rows = await sql<{ channel: Channel; value: number; at: number }[]>`
    SELECT
      channel,
      CASE channel WHEN 'soc' THEN last(value, time) ELSE sum(value * watts) END::float8 AS value,
      CASE channel WHEN 'soc' THEN max(time) ELSE min(time) END AS at
    FROM (VALUES
      ('solar', 186, 1),
      ('solar', 187, 1),
      ('solar', 188, 1),
      ('home', 178, 10),
      ('battery', 190, 1),
      ('grid', 169, 10),
      ('soc', 184, 1)
    ) AS meter (channel, register, watts)
    CROSS JOIN generate_series(1, 4) AS inverter
    CROSS JOIN LATERAL (
      SELECT time, value
      FROM metrics
      WHERE device_id = inverter AND register_address = register AND time <= now()
      ORDER BY time DESC
      LIMIT 1
    ) AS newest
    GROUP BY channel
    HAVING count(*) = 4 * count(DISTINCT register)
  `

  return Object.fromEntries(rows.map(({ channel, value, at }) => [channel, { value, at }]))
}

export async function points(slotMs: number, since: number): Promise<Point[]> {
  const extremes =
    slotMs > 5000
      ? sql`,
        json_build_object('solar', round(min(solar)), 'home', round(min(home)),
          'battery', round(min(battery)), 'grid', round(min(grid))) AS min,
        json_build_object('solar', round(max(solar)), 'home', round(max(home)),
          'battery', round(max(battery)), 'grid', round(max(grid))) AS max`
      : sql``

  return sql<Point[]>`
    SELECT
      least(max(bucket) + INTERVAL '5 seconds', now()) AS at,
      round(avg(solar)) AS solar,
      round(avg(home)) AS home,
      round(avg(battery)) AS battery,
      round(avg(grid)) AS grid,
      last(soc, bucket) AS soc
      ${extremes}
    FROM site_power
    WHERE bucket BETWEEN ${since} AND now()
    GROUP BY time_bucket(${slotMs} * INTERVAL '1 millisecond', bucket)
    ORDER BY 1
  `
}

export async function today(): Promise<TodaySlot[]> {
  // Hold each frame through short gaps. Longer ones add no energy.
  return sql<TodaySlot[]>`
    WITH frame AS (
      SELECT *, lead(bucket) OVER (ORDER BY bucket) - bucket AS step
      FROM site_power
      WHERE bucket BETWEEN date_trunc('day', now(), ${timeZone}) AND now()
    ), held AS (
      SELECT
        *,
        extract(epoch FROM CASE
          WHEN step <= ${maxGapMs} * INTERVAL '1 millisecond' THEN step
          ELSE INTERVAL '5 seconds'
        END)::float8 / 3600 AS hours
      FROM frame
    )
    SELECT
      time_bucket('5 minutes', bucket) AS at,
      sum(hours) AS hours,
      sum(solar * hours) / sum(hours) AS solar,
      sum(home * hours) / sum(hours) AS home,
      sum(greatest(grid, 0) * hours) / sum(hours) AS imported,
      sum(greatest(-grid, 0) * hours) / sum(hours) AS exported
    FROM held
    GROUP BY 1
    ORDER BY 1
  `
}

export async function outages(): Promise<Outage[]> {
  // Two consecutive full frames confirm either state, so a gap can't start or end an outage.
  // Late readings get three seconds to complete the newest frame.
  return sql<Outage[]>`
    WITH frame AS (
      SELECT bucket, grid_on, lag(bucket) OVER w AS previous, lag(grid_on) OVER w AS was_on
      FROM site_power
      WHERE bucket BETWEEN (SELECT min(bucket) FROM site_power WHERE NOT grid_on)
        AND now() - INTERVAL '8 seconds'
      WINDOW w AS (ORDER BY bucket)
    ), confirmed AS (
      SELECT
        *,
        lead(previous) OVER w AS next,
        count(*) FILTER (WHERE grid_on) OVER w AS outage
      FROM frame
      WHERE previous = bucket - INTERVAL '5 seconds' AND was_on = grid_on
      WINDOW w AS (ORDER BY bucket)
    )
    SELECT
      min(previous) AS start,
      max(bucket) + INTERVAL '5 seconds' AS "lastDown",
      last(next, bucket) AS "end"
    FROM confirmed
    WHERE NOT grid_on
    GROUP BY outage
    ORDER BY 1
  `
}

function isClock(hhmm: number) {
  return hhmm >= 0 && hhmm < 2400 && hhmm % 100 < 60
}

export async function schedule(): Promise<Schedule> {
  const [row] = await sql<
    {
      opens: number | null
      closes: number | null
      targetSoc: number | null
      permitted: boolean | null
      observedAt: number
      startsAt: number
      endsAt: number
    }[]
  >`
    WITH setting AS (
      SELECT
        max(value) FILTER (WHERE register = 255) AS opens,
        max(value) FILTER (WHERE register = 250) AS closes,
        max(value) FILTER (WHERE register = 273) AS "targetSoc",
        bool_or(value & 1 = 1) FILTER (WHERE register = 279) AS permitted,
        min(time) AS "observedAt"
      FROM unnest(ARRAY[250, 255, 273, 279]) AS register
      CROSS JOIN LATERAL (
        SELECT time, value
        FROM metrics
        WHERE device_id = 1 AND register_address = register AND time <= now()
        ORDER BY time DESC
        LIMIT 1
      ) AS newest
    ), period AS (
      SELECT
        (day + make_interval(hours => opens / 100, mins => opens % 100))
          AT TIME ZONE ${timeZone} AS "startsAt",
        (day + make_interval(
          days => (closes <= opens)::int, hours => closes / 100, mins => closes % 100
        )) AT TIME ZONE ${timeZone} AS "endsAt"
      FROM setting, generate_series(-1, 1) AS offset_days,
        date_trunc('day', now() AT TIME ZONE ${timeZone} + make_interval(days => offset_days))
          AS day
    )
    SELECT *
    FROM setting
    LEFT JOIN period ON "endsAt" > now()
    ORDER BY "startsAt"
    LIMIT 1
  `

  const { opens, closes, targetSoc, permitted, observedAt, startsAt, endsAt } = row
  if (opens === null || closes === null || targetSoc === null || permitted === null) {
    return { state: 'unavailable' }
  }
  if (!isClock(opens) || !isClock(closes) || opens === closes) return { state: 'unavailable' }
  if (targetSoc < 0 || targetSoc > 100) return { state: 'unavailable' }

  return { state: 'ready', observedAt, targetSoc, permitted, startsAt, endsAt }
}

export { sql as telemetrySql }
