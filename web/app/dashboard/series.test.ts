import { expect, test } from 'vitest'

import type { Bucket, Values } from '../../model'
import { rangeOptions, rangeSpec } from '../../ranges'

import { interpolatedValue, trace } from './geometry'
import { buildTraces } from './series'

function bucket(at: number, readings: Partial<Values>): Bucket {
  const values = { grid: null, home: null, solar: null, battery: null, soc: null, ...readings }
  return { at, ...values, min: { ...values }, max: { ...values } }
}

test.each(rangeOptions)('%s bridges a partial gap over the entire selected range', (range) => {
  const { bucketCount, bucketMs, windowMs } = rangeSpec(range)
  const history = Array.from({ length: bucketCount }, (_, i) =>
    bucket(i * bucketMs, { soc: 0 }),
  )

  history[0] = bucket(0, { battery: -5000 })
  history[0].measuredAt = { battery: 0 }
  history[bucketCount - 1] = bucket(windowMs - bucketMs, { battery: 5000 })

  const { battery, solar } = buildTraces(history, bucketMs, 15_000, windowMs)
  expect(battery.runs).toHaveLength(1)
  expect(interpolatedValue(battery, windowMs / 2)).toBeCloseTo(0)
  expect(interpolatedValue(battery, windowMs * 0.75)).toBeCloseTo(2500)
  expect(interpolatedValue(solar, windowMs / 2)).toBeNull()
  expect(history[1].battery).toBeNull()
})

test('a full outage breaks even a longer partial gap until backfill supplies coverage', () => {
  const history = Array.from({ length: 12 }, (_, i) => bucket(i * 5000, { grid: 0 }))
  history[0] = bucket(0, { home: 0 })
  history[11] = bucket(55_000, { home: 900 })
  for (let i = 5; i <= 7; i++) history[i] = bucket(i * 5000, {})

  const before = buildTraces(history, 5000, 15_000, 60_000)
  expect(before.home.runs).toHaveLength(2)
  expect(interpolatedValue(before.home, 35_000)).toBeNull()

  history[6] = bucket(30_000, { solar: 0 })
  const after = buildTraces(history, 5000, 15_000, 60_000)
  expect(after.home.runs).toHaveLength(1)
  expect(interpolatedValue(after.home, 32_500)).toBeCloseTo(450)
})

const minute = 60_000

test('SOC eases whole percentages into a trend with flat shoulders and exact endpoints', () => {
  const history = Array.from({ length: 30 }, (_, i) =>
    bucket(i * minute, { soc: i < 15 ? 77 : 78 }),
  )
  history[15].min.soc = 77
  const { soc } = buildTraces(history, minute, 0, 30 * minute)
  const level = (time: number) => interpolatedValue(soc, time * minute)

  expect(level(1)).toBe(77)
  expect(level(9)).toBe(77)
  expect(level(15)).toBeGreaterThan(77)
  expect(level(15.5)).toBeCloseTo(77.5)
  expect(level(16)).toBeLessThan(78)
  expect(level(22)).toBe(78)
  expect(level(30)).toBe(78)
  expect(level(31)).toBeNull()

  const graph = trace(
    soc,
    (at) => at / minute,
    (value) => value,
    0,
  )
  expect(graph.line).toContain('C')
  expect(graph.fill).toContain(graph.line)
  expect(graph.spikes).toBe('')
  expect(graph.tip).toEqual({ x: 30, y: 78 })
  expect(history[14].soc).toBe(77)
})

test('SOC retains peaks, valleys, long-range extrema and full gaps', () => {
  const levels = [70, 70, 71, 71, 71, 70, 69, 69, 70, null, 67, 67]
  const history = levels.map((soc, i) => bucket(i * minute, { soc }))
  history[3].max.soc = 74

  const { soc } = buildTraces(history, minute, 15_000, 12 * minute)
  expect(soc.runs).toHaveLength(2)
  expect(soc.extrema).toEqual([{ at: 4 * minute, low: 71, high: 74 }])
  expect(interpolatedValue(soc, 4 * minute)).toBe(71)
  expect(interpolatedValue(soc, 7.5 * minute)).toBe(69)
  expect(interpolatedValue(soc, 10 * minute)).toBeNull()
  expect(interpolatedValue(soc, 11 * minute)).toBe(67)
})
