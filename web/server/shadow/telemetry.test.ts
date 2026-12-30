import { beforeEach, expect, test, vi } from 'vitest'

import { clock, evening } from './clock'
import { day, manual, snapshot, valid } from './telemetry'

const sql = vi.hoisted(() => vi.fn())
vi.mock('../db', () => ({ telemetrySql: sql }))

const start = evening('2024-11-02')
const ids = [1, 2, 3, 4]
const hour = 3_600_000

beforeEach(() => sql.mockReset())

test('only the newest shared SOC before the decision is used, with all four links fresh', async () => {
  const samples = ids.map((id) => ({ id, at: start - 1000 * id, soc: 70 + id }))
  sql.mockResolvedValueOnce(samples)
  expect(await snapshot(start)).toEqual({ units: samples, observedAt: start - 4000, soc: 71 })
  const [query, from, to] = sql.mock.calls[0]
  expect(query.join('?')).toMatch(
    /SELECT DISTINCT ON[^;]+FROM public.metrics[^;]+register_address = 184/,
  )
  expect(query.join('?')).not.toMatch(/273/)
  expect([from, to]).toEqual([start - 15_000, start])

  for (const change of [
    { at: start + 1 },
    { at: start - 15_000 },
    { soc: 19 },
    { soc: null },
    { id: 2 },
  ]) {
    sql.mockResolvedValueOnce([...samples.slice(0, 3), { ...samples[3], ...change }])
    await expect(snapshot(start)).rejects.toThrow()
  }
  sql.mockResolvedValueOnce(samples.slice(1))
  await expect(snapshot(start)).rejects.toThrow()
})

function readings(at: number) {
  // Each port samples a quarter second after the preceding one. Unit 1 carries
  // 1 kW of grid import, and units 2 and 3 report opposite 2 kW flows.
  const rows = []
  for (const id of ids) {
    const values = {
      169: [100, 200, -200, 0][id - 1],
      178: 25,
      184: 25,
      186: 50,
      187: 100,
      188: 100,
      190: 500,
    }
    for (let sec = -10; sec <= 310; sec += 10) {
      const us = (at + sec * 1000 + 250 * (id - 1)) * 1000
      for (const [reg, value] of Object.entries(values))
        rows.push({ us, id, reg: Number(reg), value })
    }
  }
  return rows.sort((a, b) => a.us - b.us)
}

test('combine four streams before splitting the linear sign crossing, keeping actual support', async () => {
  const rows = readings(start)
  for (const r of rows) {
    if (r.id === 1 && r.reg === 169 && r.us > start * 1000) r.value = -100
  }
  const next = start + 300_000
  const partial = readings(next).filter((r) => {
    const seconds = (r.us / 1000 - next) / 1000
    // Drop one bracketing point, then let the shared SOC expire at 285 s.
    if (r.reg === 188 && r.id === 1 && seconds === 110) return false
    return r.reg !== 184 || seconds <= 270
  })
  sql.mockResolvedValueOnce(rows).mockResolvedValueOnce(partial).mockResolvedValue([])
  const data = await day(start)
  expect(data.coverage.slice(0, 3)).toEqual([300, 265, 0])
  expect(data.soc0[0]).toBe(25)
  expect(data.soc1[0]).toBe(25)
  expect(data.below30_h[0]).toBeCloseTo(1 / 12, 10)
  expect(data.solar[0]).toBeCloseTo(1 / 12, 10)
  expect(data.solar[1]).toBeCloseTo(1 / 12, 10)
  expect(data.home[0]).toBeCloseTo(1 / 12, 10)
  expect(data.discharge[0]).toBeCloseTo(2 / 12, 10)
  expect(data.imported[0]).toBeCloseTo(2.5 / 3600, 10)
  expect(data.exported[0]).toBeCloseTo(292.5 / 3600, 10)
  expect(data.peak_export[0]).toBeCloseTo(1, 10)
  expect(data.solar[2]).toBeNaN()
  expect(valid(data)).toBe(false)
})

test.each([
  ['2024-03-09', 23],
  ['2024-11-02', 25],
] as const)('strict eligibility across %s DST', async (date, hours) => {
  const first = evening(date)
  sql.mockImplementation((_query, from) => readings(from + 15_000))
  const data = await day(first)
  expect(data.solar).toHaveLength(hours * 12)
  expect(valid(data)).toBe(true)
  for (const [query, from, to] of sql.mock.calls) {
    expect(to - from).toBe(330_000)
    expect(query.join('?')).toMatch(/SELECT[^;]+FROM public.metrics[^;]+WHERE time BETWEEN/)
    expect(query.join('?')).not.toContain('273')
  }
  data.zero[1] = 10
  expect(valid(data)).toBe(false)
  data.zero[1] = 0
  data.coverage.fill(293)
  expect(valid(data)).toBe(false)
  data.coverage.fill(300)
  data.soc0[0] = 95
  expect(valid(data)).toBe(false)
  data.soc0[0] = 25
  data.imported.fill(0.31)
  data.soc.fill(26)
  data.discharge.fill(0)
  expect(valid(data)).toBe(false)
})

test('detect sustained grid zeros separately in each five-minute interval', async () => {
  const zeros = readings(start).map((r) => (r.reg === 169 ? { ...r, value: 0 } : r))
  sql.mockResolvedValueOnce(zeros).mockResolvedValue([])
  expect((await day(start)).zero.slice(0, 2)).toEqual([300, 0])
})

test('neither manual choices nor realized telemetry can be loaded on an unfinished day', async () => {
  const future = evening('2099-08-01')
  await expect(day(future)).rejects.toThrow()
  await expect(manual(future)).rejects.toThrow()
  expect(sql).not.toHaveBeenCalled()
})

test('manual consensus spans both repeated hours, keeps later changes and rejects missing or unstable evidence', async () => {
  const end = clock(start).end
  const morning = start + 9 * hour
  const rows = []
  for (let at = start; at < morning; at += 120_000) {
    for (const id of ids) rows.push({ id, at, target: 85 })
  }
  sql.mockResolvedValueOnce([
    { id: 1, at: start - 300_000, target: 75 },
    ...rows,
    { id: 3, at: morning, target: 95 },
  ])
  const result = await manual(start)
  expect(result.target).toBe(85)
  expect(result.changes.map((c) => c.period)).toEqual(['before', 'later'])
  const [query, from, to] = sql.mock.calls[0]
  expect(query.join('?')).toMatch(/SELECT[^;]+FROM public.metrics[^;]+register_address = 273/)
  expect(from).toBeLessThan(start - 300_000)
  expect(to).toBe(end)
  sql.mockResolvedValueOnce(rows.slice(1))
  expect(await manual(start)).toMatchObject({ target: null, missing: [1] })
  sql.mockResolvedValueOnce(rows.filter((r) => r.at !== start + 120_000))
  expect(await manual(start)).toMatchObject({ target: null, missing: ids })
  rows[rows.length - 1].target = 95
  sql.mockResolvedValueOnce(rows)
  expect(await manual(start)).toMatchObject({
    target: null,
    initial_target: 85,
    changed: true,
    disagreement: true,
  })
})
