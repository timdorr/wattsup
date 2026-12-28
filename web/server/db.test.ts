import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'

const frameMs = 5000
const inverters = [1, 2, 3, 4]
// Per inverter. The site makes 12 kW of solar and imports 2 kW.
const steady = { 186: 3000, 187: 0, 188: 0, 178: 100, 190: 500, 169: 50, 184: 80 }

let container: string
let sql: postgres.Sql
let db: typeof import('./db')
let dashboard: typeof import('./dashboard')

function docker(...args: string[]) {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim()
}

beforeAll(async () => {
  container = docker(
    ...['run', '--rm', '--detach', '--publish', '127.0.0.1::5432'],
    ...['--env', 'POSTGRES_HOST_AUTH_METHOD=trust', 'timescale/timescaledb:2.32.2-pg17'],
    // The time limit removes the container even if the run is interrupted.
    ...['timeout', '300', 'docker-entrypoint.sh', 'postgres'],
    // Refreshes would keep rows that a later test deletes.
    ...['-c', 'timescaledb.max_background_workers=0'],
  )
  const [host, port] = docker('port', container, '5432').split(':')
  for (const [name, value] of Object.entries({ HOST: host, PORT: port, USER: 'postgres' })) {
    vi.stubEnv(`PG${name}`, value)
  }
  vi.stubEnv('PGDATABASE', 'postgres')

  sql = postgres({ onnotice: () => {} })
  await vi.waitFor(() => sql`SELECT`, { timeout: 30_000, interval: 250 })

  for (const name of [
    '20250618141940_create_metrics_table',
    '20261228170000_create_site_power',
  ]) {
    const migration = readFileSync(`../db/migrations/${name}.sql`, 'utf8')
    await sql.unsafe(migration.split('-- migrate:down')[0])
  }

  db = await import('./db')
  dashboard = await import('./dashboard')
}, 60_000)

afterAll(async () => {
  await sql?.end({ timeout: 1 })
  if (container) docker('rm', '--force', container)
})

beforeEach(() => sql`DELETE FROM metrics`)

async function insert(time: number, device: number, values: Record<number, number>) {
  const rows = Object.entries(values).map(([register, value]) => ({
    time: new Date(time),
    device_id: device,
    register_address: Number(register),
    value,
  }))
  await sql`INSERT INTO metrics ${sql(rows)}`
}

// Each character is one five-second frame, ending with the last full one:
// 1 for normal readings, 0 for no grid power, - for exporting and a dot for no readings.
async function record(pattern: string) {
  const end = Math.floor(Date.now() / frameMs) * frameMs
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

test('imports and exports are counted separately, for as long as each was measured', async () => {
  await record('1..-')

  const energy = { imported: 0, exported: 0 }
  for (const { hours, imported, exported } of await db.today()) {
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

test('a frame still receiving readings does not confirm an outage', async () => {
  await record('110')
  for (const device of inverters) await insert(Date.now(), device, { ...steady, 169: 0 })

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
