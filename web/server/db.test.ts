import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'

import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'

import { isFresh } from '../app/freshness'

const frameMs = 5000
const slotMs = 300_000
const inverters = [1, 2, 3, 4]
// Per inverter. The site makes 12 kW of solar and imports 2 kW.
const steady = { 186: 3000, 187: 0, 188: 0, 178: 100, 190: 500, 169: 50, 184: 80 }

let start = Date.parse('2026-12-15T12:00:00-05:00')
let container: string
let sql: postgres.Sql
let db: typeof import('./db')
let dashboard: typeof import('./dashboard')

async function docker(...args: string[]) {
  const { stdout } = await promisify(execFile)('docker', args)
  return stdout.trim()
}

async function setNow(time: number) {
  vi.setSystemTime(time)
  await sql.unsafe(`
    CREATE OR REPLACE FUNCTION clock.now() RETURNS timestamptz STABLE LANGUAGE sql
    AS 'SELECT to_timestamp(${time / 1000})'
  `)
}

beforeAll(async () => {
  container = await docker(
    ...['run', '--rm', '--detach', '--publish', '127.0.0.1::5432'],
    ...['--env', 'POSTGRES_HOST_AUTH_METHOD=trust', 'timescale/timescaledb:2.32.2-pg17'],
    // The time limit removes the container even if the run is interrupted.
    ...['timeout', '300', 'docker-entrypoint.sh', 'postgres'],
    // Refreshes would keep rows that a later test deletes.
    ...['-c', 'timescaledb.max_background_workers=0'],
  )
  const [host, port] = (await docker('port', container, '5432')).split(':')
  for (const [name, value] of Object.entries({ HOST: host, PORT: port, USER: 'postgres' })) {
    vi.stubEnv(`PG${name}`, value)
  }
  vi.stubEnv('PGDATABASE', 'postgres')

  sql = postgres({ onnotice: () => {} })
  await vi.waitFor(() => sql`SELECT`, { timeout: 30_000, interval: 250 })

  for (const name of [
    '20250618141940_create_metrics_table',
    '20261228170000_create_site_power',
    '20261230170000_create_predictions',
  ]) {
    const migration = readFileSync(`../db/migrations/${name}.sql`, 'utf8')
    await sql.unsafe(migration.split('-- migrate:down')[0])
  }

  // Let the queries find clock.now() before the built-in now().
  await sql`CREATE SCHEMA clock`
  await sql`ALTER DATABASE postgres SET search_path = clock, public, pg_catalog`

  db = await import('./db')
  dashboard = await import('./dashboard')
}, 180_000)

afterAll(async () => {
  await sql?.end({ timeout: 1 })
  if (container) await docker('rm', '--force', container)
})

beforeEach(async () => {
  await sql`DELETE FROM metrics`
  await sql`TRUNCATE public.predictions`
  // Move past anything the previous test cached.
  start += 2 * slotMs
  await setNow(start)
})

async function insert(time: number, device: number, values: Record<number, number>) {
  const rows = Object.entries(values).map(([register, value]) => ({
    time: new Date(time),
    device_id: device,
    register_address: Number(register),
    value,
  }))
  await sql`INSERT INTO metrics ${sql(rows)}`
}

// Each character is one five-second frame:
// 1 for normal readings, 0 for no grid power, - for exporting and a dot for no readings.
async function record(pattern: string, end = start) {
  const at = (index: number) => end - (pattern.length - index) * frameMs

  for (const [index, frame] of [...pattern].entries()) {
    if (frame === '.') continue
    const grid = { '1': 50, '0': 0, '-': -50 }[frame]!
    for (const device of inverters) {
      await insert(at(index) + 1000, device, { ...steady, 169: grid })
    }
  }

  return at
}

test('energy covers measured time and short gaps only', async () => {
  await record('1......1..1')

  const { today } = await dashboard.live('5m')
  expect(today.solar).toBeCloseTo((12 * (5 + 15 + 5)) / 3600, 6)
  expect(today.imported).toBeCloseTo((2 * (5 + 15 + 5)) / 3600, 6)
})

test.each([
  ['inside a five-minute slot', 1, 0],
  ['across two slots', 2, 10_000],
])('imports and exports count for as long as each was measured, %s', async (_, count, past) => {
  await record('1..-', start - slotMs + past)

  const slots = await db.today()
  expect(slots).toHaveLength(count)

  const energy = { imported: 0, exported: 0 }
  for (const { hours, imported, exported } of slots) {
    energy.imported += imported * hours
    energy.exported += exported * hours
  }
  expect(energy.imported).toBeCloseTo((2000 * 15) / 3600, 6)
  expect(energy.exported).toBeCloseTo((2000 * 5) / 3600, 6)
})

test('isolated readings of zero grid power are not an outage', async () => {
  await record('110..0.1010.0.')

  expect(await db.outages()).toEqual([])
})

test('late readings have three seconds to arrive before a frame confirms an outage', async () => {
  const at = await record('1100')

  await setNow(at(4) + 2999)
  expect(await db.outages()).toEqual([])

  await setNow(at(4) + 3000)
  expect(await db.outages()).toEqual([{ start: at(2), lastDown: at(4), end: null }])

  await insert(at(4) - 1, 4, { 169: 50 })
  expect(await db.outages()).toEqual([])
})

test('an outage lasts through a gap and a single frame with grid power', async () => {
  const at = await record('11.000..............0.1.00100.1.11.')

  expect(await db.outages()).toEqual([{ start: at(3), lastDown: at(29), end: at(32) }])
})

test('an outage stays open while there are no readings', async () => {
  const at = await record('11000.1........')

  expect(await db.outages()).toEqual([{ start: at(2), lastDown: at(5), end: null }])
})

test('readings dated in the future are ignored', async () => {
  const settings = { 250: 700, 255: 2300, 273: 85, 279: 1 }
  await record('11')
  await insert(Date.now() - 1000, 1, settings)

  const tomorrow = Date.now() + 24 * 3_600_000
  for (const time of [tomorrow, tomorrow + frameMs]) {
    for (const device of inverters) await insert(time, device, { ...steady, 169: 0, 184: 20 })
  }
  await insert(tomorrow, 1, { ...settings, 273: 50 })

  const now = Date.now()
  const latest = await db.latest()
  for (const { at } of Object.values(latest)) expect(at).toBeLessThanOrEqual(now)
  expect(latest.soc?.value).toBe(80)

  expect(await db.points(frameMs, now - 60_000)).toHaveLength(2)
  expect(await db.outages()).toEqual([])
  expect(await db.schedule()).toMatchObject({ state: 'ready', targetSoc: 85 })

  const hours = (await db.today()).reduce((sum, slot) => sum + slot.hours, 0)
  expect(hours).toBeCloseTo(10 / 3600, 6)
})

test('a silent inverter holds back the power readings but not SOC', async () => {
  const at = await record('1....')
  for (const device of [1, 2, 3]) await insert(at(4), device, steady)

  const { soc, ...power } = await db.latest()
  expect(soc?.at).toBe(at(4))
  expect(Object.values(power).map((sample) => sample.at)).toEqual(Array(4).fill(at(0) + 1000))
})

test.each([
  ['keeps discharging', 500, 'discharging'],
  ['starts charging', -4000, 'unavailable'],
  ['stops', 0, 'unavailable'],
])('when the battery %s after the last full frame', async (_, battery, state) => {
  await record('1'.repeat(12) + '...')
  await setNow(start + 1600)
  for (const device of inverters) await insert(start, device, { 190: battery, 184: 80 })

  const { now, latest, prediction } = await dashboard.live('5m')
  expect(latest.battery?.value).toBe(4 * battery)
  expect(isFresh(latest.battery, now) && isFresh(latest.soc, now)).toBe(true)
  expect(prediction.state).toBe(state)
})

test('a restricted dashboard login can append private forecasts once and only read telemetry', async () => {
  const { evening, minute, clock, addDays } = await import('./shadow/clock')
  const { openStore } = await import('./shadow/store')
  const { issue } = await import('./shadow/issue')
  const { snapshot } = await import('./shadow/telemetry')
  const { training } = await import('./shadow/profiles')
  const { siteId } = await import('./shadow/config')
  const when = evening('2098-04-08')
  const cutoff = when - 5 * minute
  const day = clock(when).day
  const site = {
    latitude: 0,
    longitude: 0,
    azimuth: 180,
    tilt: 20,
    altitude: 50,
    turbidity: Array(12).fill(3),
    dc_kw: 10,
  }

  for (const id of inverters) {
    await insert(cutoff - 500, id, { 184: 65 })
    await insert(cutoff + 500, id, { 184: 66 })
  }
  expect((await db.telemetrySql`SHOW transaction_read_only`)[0].transaction_read_only).toBe(
    'on',
  )
  await sql`CREATE ROLE prediction_test LOGIN`
  await sql`GRANT SELECT ON public.metrics TO prediction_test`
  await sql`GRANT SELECT, INSERT ON public.predictions TO prediction_test`
  await sql`ALTER ROLE prediction_test SET default_transaction_read_only = on`

  vi.stubEnv('PGUSER', 'prediction_test')
  const store = openStore()
  const peer = openStore()
  try {
    const [grants] =
      await sql`SELECT has_table_privilege('prediction_test','metrics','INSERT') AS metrics,
      has_table_privilege('prediction_test','predictions','UPDATE') AS edits`
    expect(grants).toMatchObject({ metrics: false, edits: false })
    expect(await store.append(day, [{ kind: 'forecast', data: {} }], 1)).toBe(0)
    for (let i = 0; i < 7; i++) {
      const date = addDays('2098-04-07', -i)
      const v = Array(288).fill(0)
      const input = await training(
        evening(addDays(date, -1)),
        site,
        {
          solar: v,
          home: Array(288).fill(0.4),
          soc: v,
          peak_pv: v,
          peak_export: v,
          coverage: Array(288).fill(300),
        },
        {},
      )
      await store.append(date, [{ kind: 'history', data: { site: siteId(site), input } }])
    }
    expect(await store.site()).toBeUndefined()
    await store.append('2098-04-07', [{ kind: 'site', data: site }])
    expect(await peer.site()).toEqual(site)
    expect(
      await peer.append('2098-04-08', [{ kind: 'site', data: { ...site, tilt: 99 } }]),
    ).toBe(0)
    expect(await store.site()).toEqual(site)
    await store.checkSite(siteId(site))
    await expect(store.checkSite('different')).rejects.toThrow()
    // A preview cannot replace a missing official run.
    await store.append(day, [{ kind: 'preview', source: 'IFS-1', data: { model: 'IFS' } }])
    await Promise.all(
      [store, peer].map((db) => issue(db, site, when, snapshot, () => cutoff + 45_000)),
    )
    await issue(
      peer,
      site,
      when,
      async () => {
        throw new Error('snapshot was replaced')
      },
      () => cutoff + 2 * minute,
    )
    const captured = await peer.records<{ state: { soc: number } }>(day, 'snapshot')
    expect(captured).toHaveLength(1)
    expect(captured[0].data.state.soc).toBe(65)
    const decisions = await peer.records<{ status: string }>(day, 'forecast')
    expect(decisions).toHaveLength(4)
    expect(decisions.find((d) => d.source === 'A')?.data.status).toBe('ready')
    expect(decisions.filter((d) => d.data.status === 'unavailable')).toHaveLength(3)
    expect(await store.report()).toEqual([])
    expect((await sql`SELECT count(*)::int AS n FROM public.metrics`)[0].n).toBe(8)
  } finally {
    await peer.close()
    await store.close()
    vi.stubEnv('PGUSER', 'postgres')
  }
})

test('historical import is atomic, idempotent and cannot claim live or training rows', async () => {
  const { openStore } = await import('./shadow/store')
  const { evening, minute, addDays } = await import('./shadow/clock')
  const db = openStore()
  const first = '2026-12-12'
  const delivery = '2026-12-09'
  const start = evening(addDays(delivery, -1))
  const cutoff = start - 5 * minute
  const entry = {
    day: delivery,
    data: {
      site: 'site',
      score: { day: delivery, status: 'complete' },
      display: {
        date: delivery,
        measured: { target: null, home: 180, solar: 130, minimum: 45 },
        forecasts: { IFS: { home: 160, solar: 120, minimum: 42, target: 78 } },
      },
      replay: { cutoff, predictions: { IFS: { status: 'ready' } } },
    },
  }
  async function* rows(reject = false) {
    yield entry as unknown as import('./shadow/replay').Replay
    if (reject) yield { ...entry, day: first } as unknown as import('./shadow/replay').Replay
  }
  try {
    await db.append(delivery, [{ kind: 'site', data: { test: true } }])
    await db.append(first, [{ kind: 'start', data: { site: 'site' } }])
    await db.append(delivery, [{ kind: 'history', data: { privateSeed: true } }])
    const prior = await db.records(delivery, 'history')
    expect(await db.backfill(rows())).toMatchObject({ eligible: 1, inserted: 0 })
    await expect(db.backfill(rows(true), true)).rejects.toThrow()
    expect(await db.records(delivery, 'evaluation')).toHaveLength(0)
    expect(await db.backfill(rows(), true)).toMatchObject({ inserted: 1 })
    expect(await db.backfill(rows(), true)).toMatchObject({ existing: 1, inserted: 0 })
    expect(await db.records(delivery, 'history')).toEqual(prior)
    expect(await db.records(delivery, 'forecast')).toHaveLength(0)
    expect(await db.records(delivery, 'snapshot')).toHaveLength(0)
    const { predictions } = await import('./shadow/page')
    const history = (await predictions(evening('2026-12-12') - minute)).history
    const day = history.find((d) => d.date === delivery)
    expect(day?.forecasts.IFS?.target).toBe(78)
    expect(day?.measured?.target).toBeNull()
    expect(await db.report()).toEqual([])
  } finally {
    await db.close()
  }
})

test('completed forecasts survive gaps without publishing partial totals or private inputs', async () => {
  const { predictions } = await import('./shadow/page')
  const { evening, minute } = await import('./shadow/clock')
  const { openStore } = await import('./shadow/store')
  const store = openStore()
  const date = '2026-12-06'
  const forecast = {
    status: 'ready',
    profile: { solar: [10, 25], home: [45, 55], reasons: ['private'] },
    plan: { low: 21, options: [{ min_soc: 22 }, { min_soc: 23 }] },
  }
  try {
    await store.append(date, [
      { kind: 'site', data: { private: true } },
      {
        kind: 'evaluation',
        data: {
          score: { status: 'invalid' },
          reason: 'missing telemetry',
          actual: {
            coverage: [300, 0],
            solar: [10, null],
            home: [null, 15],
            min_soc: [null, 42, 31],
          },
          manual: { target: null, initial_target: 81 },
          replay: { predictions: { IFS: forecast, HRRR: { status: 'unavailable' } } },
        },
      },
    ])
    const bins = (v: number) => Array(288).fill(v)
    await store.append('2026-12-05', [
      {
        kind: 'evaluation',
        data: {
          score: { status: 'invalid' },
          reason: 'missing initial SOC',
          actual: { coverage: bins(300), home: bins(0.5), solar: bins(0), min_soc: bins(55) },
          manual: { target: 85 },
        },
      },
    ])

    const live = {
      status: 'ready',
      display: {
        status: 'official',
        target: 70,
        minimum: 45,
        solar: 25,
        home: 85,
        curve: [77, 45],
      },
    }
    await sql`INSERT INTO predictions (delivery,kind,source,recorded_at,data)
      VALUES ('2026-12-07','forecast','HRRR','2026-12-06 22:58-05',${sql.json(live)}),
             ('2026-12-07','forecast','IFS','2026-12-06 23:01-05',${sql.json(live)})`

    const now = evening('2026-12-08') - minute
    await setNow(evening(date) - minute)
    expect((await predictions(now)).history.at(-2)?.forecasts).toEqual({})

    await setNow(now)
    const history = (await predictions(now)).history
    expect(history.at(-3)?.measured).toEqual({ solar: 0, home: 144, minimum: 55, target: 85 })
    expect(history.at(-2)).toEqual({
      date,
      incomplete: true,
      forecasts: { IFS: { target: 21, minimum: 23, solar: 35, home: 100 } },
      measured: { solar: null, home: null, minimum: 31, target: null },
    })
    expect(history.at(-1)).toEqual({
      date: '2026-12-07',
      measured: null,
      forecasts: { HRRR: { target: 70, minimum: 45, solar: 25, home: 85 } },
    })
  } finally {
    await store.close()
  }
})
