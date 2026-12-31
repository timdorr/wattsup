import { expect, test, vi } from 'vitest'

import { evening, minute, clock } from './clock'
import { issue, type Frozen } from './issue'
import type { Store } from './store'
import { score } from './evaluation'
import { evaluate } from './dispatch'

vi.mock('../target', () => {
  throw new Error('The scheduler must not import the editor')
})
const site = {
  latitude: 0,
  longitude: 0,
  altitude: 0,
  dc_kw: 5,
  tilt: 15,
  azimuth: 180,
  turbidity: Array(12).fill(3),
}
const start = evening('2026-12-27')
const cutoff = start - 5 * minute
const read = vi.fn(async (at: number) => ({ soc: 60, units: [], observedAt: at - 2000 }))

function fixture() {
  const records: { data: unknown; kind: string; at: number; source: string }[] = []
  const store = {
    records: vi.fn(async (_: string, kind: string) => records.filter((r) => r.kind === kind)),
    history: vi.fn(async () => []),
    training: vi.fn(async () => []),
    append: vi.fn(async (_: string, entries: typeof records) => {
      records.push(...entries.map((e) => ({ ...e, at: cutoff })))
    }),
  }
  return { records, store, db: store as unknown as Store }
}

test('a delayed tick uses the cutoff SOC even when the bank has changed since', async () => {
  const { db, records } = fixture()
  const tick = cutoff + 59_000
  const sample = vi.fn(async (at: number) => ({
    soc: at > cutoff ? 61 : 60,
    observedAt: at - 2000,
    units: [],
  }))

  await issue(db, site, start, sample, () => tick)
  expect(sample).toHaveBeenCalledWith(cutoff)
  expect(records[0].data).toMatchObject({ cutoff, captured: tick, state: { soc: 60 } })
})

test('a late read cannot shift the freshness window or extend the capture deadline', async () => {
  const { db, records } = fixture()
  for (const observedAt of [cutoff - 15_000, cutoff + 1]) {
    await issue(
      db,
      site,
      start,
      async () => ({ soc: 60, units: [], observedAt }),
      () => cutoff + 1000,
    )
  }
  let time = cutoff
  await issue(
    db,
    site,
    start,
    async (at) => {
      time = cutoff + minute
      return read(at)
    },
    () => time,
  )
  expect(records).toEqual([])
})

test('skip a missed snapshot, and never publish after the decision', async () => {
  const { db, records, store } = fixture()
  for (const t of [cutoff - 1, cutoff + minute, start])
    await issue(db, site, start, read, () => t)
  expect(records).toEqual([])
  let now = cutoff
  store.training.mockImplementation(async () => {
    now = start
    return []
  })
  await issue(db, site, start, read, () => now)
  expect(records.map((r) => r.kind)).toEqual(['snapshot'])
  const frozen = records[0].data as Frozen
  expect(frozen.cutoff).toBe(cutoff)
  expect(store.history).toHaveBeenCalledWith(cutoff)
  frozen.captured = start
  await expect(issue(db, site, start, read, () => cutoff + minute)).rejects.toThrow(
    'Invalid shadow snapshot',
  )
})

test('reject unreleased training data including the day still underway at 22:55', async () => {
  const { db, store, records } = fixture()
  store.training.mockResolvedValue([{ start: evening('2026-12-26') }] as never)
  await expect(issue(db, site, start, read, () => cutoff)).rejects.toThrow('Unreleased')
  expect(records).toHaveLength(1)
})

test('keep actual starts and manual choices separate from issued predictions', () => {
  const array = (n: number) => clock(start).slots.map(() => n)
  const solar = array(0),
    home = array(0.2)
  const plan = evaluate(start, solar, home, 30)
  const actual = {
    start,
    solar,
    home,
    soc: array(55),
    soc0: array(55),
    soc1: array(55),
    min_soc: array(55),
    below30_h: array(0),
    imported: array(0.01),
    exported: array(0),
    zero: array(0),
    discharge: array(0.1),
    peak_pv: solar,
    peak_export: solar,
    coverage: array(300),
  }
  const profile = { home, solar, baselineDays: [], reasons: [] }
  const scored = (target: number | null) =>
    score(actual, 80, target, { A: { status: 'ready', plan, profile } })
  expect(scored(null).manual).toBeNull()
  expect(scored(100).weather).toEqual(scored(20).weather)
  expect(scored(100).weather?.A?.low?.target).toBe(plan.low)
  expect(scored(100).weather?.A?.low?.cost).toBe(
    evaluate(start, solar, home, 80).options[plan.low - 20].cost,
  )
  expect(scored(100).measured?.imports).toBeCloseTo(2.88)
})

test('scheduler imports without loading the manual editor', async () => {
  const { jobs } = await import('./schedule')
  const { db, records } = fixture()
  await jobs(db, site, () => start + 1)()
  expect(records).toEqual([])
})
