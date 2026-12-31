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

test('concurrent prediction jobs freeze one cutoff SOC and leave telemetry untouched', async ({
  onTestFinished,
}) => {
  const { evening, minute, hour, clock, addDays } = await import('./predictions/clock')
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
    await insert(cutoff - hour - 500, id, { 184: 85 })
    await insert(cutoff - 500, id, { 184: 65 })
    await insert(cutoff + 500, id, { 184: 66 })
  }

  await sql`CREATE ROLE prediction_test LOGIN`
  await sql`GRANT SELECT ON public.metrics TO prediction_test`
  await sql`GRANT SELECT, INSERT ON public.predictions TO prediction_test`
  await sql`ALTER ROLE prediction_test SET default_transaction_read_only = on`
  vi.stubEnv('PGUSER', 'prediction_test')
  onTestFinished(() => {
    vi.stubEnv('PGUSER', 'postgres')
    vi.unstubAllGlobals()
  })
  const { jobs } = await import('./predictions/schedule')
  const store = await import('./predictions/store')
  await sql`INSERT INTO predictions VALUES (${day},'site','',DEFAULT,${sql.json(site)})`
  await setNow(cutoff - hour)
  const installed = await store.loadSite()
  const solar = Array(288).fill(0)
  const home = Array(288).fill(0.4)
  for (let i = 0; i < 7; i++) {
    const date = addDays('2098-04-07', -i)
    const input = { start: evening(addDays(date, -1)), solar, home, pairs: {} }
    await store.append(date, [{ kind: 'history', data: { site: installed.id, input } }])
  }

  // Only IFS publishes a usable cycle. Real scheduler code builds and freezes the plans.
  vi.stubGlobal('fetch', async (url: URL | string) => {
    if (typeof url === 'string') return Response.json({})
    if (url.searchParams.get('models') !== 'ecmwf_ifs')
      return new Response(null, { status: 429 })
    const run = Date.parse(url.searchParams.get('run') + 'Z')
    const time = Array.from({ length: 120 }, (_, i) =>
      new Date(run + i * hour).toISOString().slice(0, 16),
    )
    return Response.json({
      utc_offset_seconds: 0,
      hourly: {
        time,
        temperature_2m: time.map(() => 15),
        cloud_cover: time.map(() => 30),
        shortwave_radiation: time.map(() => 120),
      },
      hourly_units: { temperature_2m: '°C', cloud_cover: '%', shortwave_radiation: 'W/m²' },
    })
  })
  const { refreshPreviews } = await import('./predictions/preview')
  const { prepare } = await import('./predictions/issue')
  await refreshPreviews(installed, when)
  await setNow(cutoff - 2 * minute)
  await prepare(installed, when)
  await setNow(cutoff + 45_000)
  await Promise.all([jobs(installed)(), jobs(installed)()])
  await setNow(cutoff + 2 * minute)
  await jobs(await store.loadSite())()

  const captured = await store.records<{ state: { soc: number } }>(day, 'snapshot')
  expect(captured).toHaveLength(1)
  expect(captured[0].data.state.soc).toBe(65)
  const decisions = await store.records<{ status: string }>(day, 'forecast')
  expect(decisions).toHaveLength(4)
  expect(decisions.find((d) => d.source === 'A')?.data.status).toBe('ready')
  expect(decisions.filter((d) => d.data.status === 'unavailable')).toHaveLength(2)
  expect((await sql`SELECT count(*)::int AS n FROM public.metrics`)[0].n).toBe(12)

  const { predictions } = await import('./predictions/page')
  const page = await predictions()
  const [first, second, third] = page.nights.map((n) => n.plans.IFS!)
  expect(first.curve[0]).toBe(65)
  expect(second.curve[0]).toBe(first.curve.at(-1))
  expect(third.curve[0]).toBe(second.curve.at(-1))
  expect(JSON.stringify(page)).not.toMatch(
    /latitude|longitude|turbidity|profile|runs|options|later|failures/i,
  )
})

test('completed forecasts survive gaps without publishing partial totals or private inputs', async () => {
  const { predictions } = await import('./predictions/page')
  const { evening, minute } = await import('./predictions/clock')
  const store = await import('./predictions/store')
  const date = '2026-12-06'
  const forecast = {
    status: 'ready',
    profile: { solar: [10, 25], home: [45, 55], reasons: ['private'] },
    plan: { low: 21, options: [{ min_soc: 22 }, { min_soc: 23 }] },
  }
  await sql`INSERT INTO predictions (delivery,kind,source,data) VALUES (${date},'site','','{}')`
  await store.append(date, [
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
})

test('history fills only supported interior energy gaps and yields to late measurements', async ({
  onTestFinished,
}) => {
  const { clock, evening, minute, addDays } = await import('./predictions/clock')
  const { predictions } = await import('./predictions/page')
  const { settle } = await import('./predictions/settle')
  const telemetry = await import('./predictions/telemetry')
  const store = await import('./predictions/store')
  const site = {
    latitude: 0,
    longitude: 0,
    dc_kw: 10,
    tilt: 20,
    altitude: 50,
    azimuth: 180,
    turbidity: Array(12).fill(3),
  }
  const day = '2026-11-01'
  const start = evening(addDays(day, -1))
  const { end, slots } = clock(start)
  const bins = (n: number) => slots.map(() => n)
  const actual = {
    start,
    coverage: bins(300),
    solar: bins(1),
    home: bins(1),
    soc: bins(50),
    soc0: bins(50),
    soc1: bins(50),
    min_soc: bins(50),
    zero: bins(0),
    imported: bins(0),
    exported: bins(0),
    discharge: bins(0),
    below30_h: bins(0),
    peak_export: bins(0),
    peak_pv: bins(12),
  }
  // On this 25-hour day, one half-supported bin and two empty bins sit
  // between fully observed anchors. The measured zero must retain its weight.
  const gap = structuredClone(actual)
  gap.coverage.splice(11, 3, 150, 0, 0)
  gap.solar.splice(10, 5, 0, 0, NaN, NaN, 4)
  gap.home.splice(10, 5, 0.5, 3, NaN, NaN, 1.5)
  gap.min_soc.splice(11, 3, 20, NaN, NaN)
  const rows = vi.spyOn(telemetry, 'day').mockResolvedValue(gap)
  onTestFinished(() => {
    rows.mockRestore()
  })
  await setNow(end + 15 * minute)
  await sql`INSERT INTO predictions VALUES (${day},'site','',DEFAULT,${sql.json(site)})`
  for (const id of inverters) await insert(start - 500, id, { 184: 50 })
  const installed = await store.loadSite()
  await settle(installed, day, Date.now())
  const provisional = (await predictions()).history.at(-1)!
  expect(provisional.interpolated).toBe(true)
  expect(provisional.measured).toEqual({
    solar: 304.5,
    home: 301.125,
    minimum: 20,
    target: null,
  })
  expect(provisional.forecasts).toEqual({})
  expect(await store.records(day, 'evaluation')).toHaveLength(0)
  expect(await store.records(day, 'history')).toHaveLength(0)

  for (const change of [
    { coverage: gap.coverage.slice().fill(0, 0, 1) },
    { coverage: gap.coverage.slice().fill(150, -1) },
    { coverage: gap.coverage.slice().fill(0, 10, 15) },
    { coverage: gap.coverage.slice().fill(0, 30, 34) },
    { zero: gap.zero.slice().fill(10, 80, 81) },
    { home: gap.home.slice().fill(NaN, 14, 15) },
  ]) {
    rows.mockResolvedValue({ ...gap, ...change })
    await settle(installed, day, Date.now())
    expect((await predictions()).history.at(-1)?.measured).toBeNull()
  }
  rows.mockResolvedValue(gap)
  await settle(installed, day, Date.now())
  expect((await predictions()).history.at(-1)?.interpolated).toBe(true)
  // A late upload wins. Only the unmodified complete series may enter training.
  rows.mockResolvedValue(actual)
  await settle(installed, day, Date.now())
  expect((await predictions()).history.at(-1)?.measured?.solar).toBe(300)
  expect(await store.records(day, 'history')).toHaveLength(1)
})
