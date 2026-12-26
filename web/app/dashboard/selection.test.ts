import { expect, test } from 'vitest'

import type { Bucket } from '../../model'

import {
  bucketAt,
  cursorReadings,
  readingText,
  representativeTime,
  stepBucket,
  timeAt,
  tooltipPosition,
} from './selection'
import { buildTraces } from './series'

function bucket(at: number, grid: number | null): Bucket {
  const values = { solar: null, home: null, battery: null, soc: null, grid }
  return { at, ...values, min: values, max: values }
}

test('a timestamp selected on the charge trend matches the power charts', () => {
  const main = (time: number) => (time / 1000) * 1100
  const charge = (time: number) => 4 + (time / 1000) * 461

  expect(timeAt(main(895), 0, 1000, main)).toBe(895)
  expect(timeAt(charge(895), 0, 1000, charge)).toBe(895)
  expect(timeAt(0, 0, 1000, charge)).toBe(0)
  expect(timeAt(470, 0, 1000, charge)).toBe(1000)
})

test('selection stays within its own bucket even in gaps', () => {
  const rows = [bucket(0, 0), bucket(5000, null), bucket(10000, 5200)]

  expect(bucketAt(rows, -1, 5000)).toBeNull()
  expect(bucketAt(rows, 4999, 5000)).toBe(rows[0])
  expect(bucketAt(rows, 5000, 5000)).toBe(rows[1])
  expect(bucketAt(rows, 14999, 5000)).toBe(rows[2])
  expect(bucketAt(rows, 15000, 5000)).toBe(rows[2])
  expect(bucketAt(rows, 15001, 5000)).toBeNull()
})

test('representative time uses the last real sample, including partial intervals', () => {
  const sample = bucket(60_000, 1000)
  expect(representativeTime(sample, 62_300, 60_000)).toBe(62_300)

  sample.measuredAt = { solar: 61_497, grid: 61_500 }
  expect(representativeTime(sample, 62_300, 60_000)).toBe(61_500)
})

test('keyboard steps visit available buckets, including actual zeroes', () => {
  const rows = [bucket(0, 0), bucket(5000, null), bucket(10000, -2000)]

  expect(stepBucket(rows, undefined, -1)).toBe(rows[2])
  expect(stepBucket(rows, 10_000, -1)).toBe(rows[0])
  expect(stepBucket(rows, 0, 1)).toBe(rows[2])
  expect(stepBucket(rows, 10_000, 1)).toBeUndefined()
})

test('inspection presents signed flow directions separately from missing values', () => {
  expect(readingText('battery', -4013)).toBe('4.01 kW charging')
  expect(readingText('battery', 4002)).toBe('4.00 kW discharging')
  expect(readingText('grid', 3301)).toBe('3.30 kW importing')
  expect(readingText('grid', -2201)).toBe('2.20 kW exporting')
  expect(readingText('grid', 0)).toBe('0.00 kW idle')
  expect(readingText('solar', null)).toBe('No reading')
  expect(readingText('soc', 0)).toBe('0%')
})

test('a tooltip near the desktop edges avoids the selected point and stays inside the screen', () => {
  const viewport = { width: 1280, height: 720 }
  const tip = { width: 310, height: 200 }
  const top = tooltipPosition({ top: 5, bottom: 140 }, 20, tip, viewport, false)
  const bottom = tooltipPosition({ top: 600, bottom: 719 }, 1270, tip, viewport, false)

  expect(top.left).toBeGreaterThan(20)
  expect(top.top).toBeGreaterThanOrEqual(0)
  expect(bottom.left + tip.width).toBeLessThan(1270)
  expect(bottom.top + tip.height).toBeLessThanOrEqual(viewport.height)
})

test('touch tooltips move away from the plot in portrait and to the side in landscape', () => {
  const portrait = { width: 390, height: 844 }
  const landscape = { width: 844, height: 390 }
  const tip = { width: 286, height: 180 }

  const upper = tooltipPosition({ top: 10, bottom: 145 }, 380, tip, portrait, true)
  expect(upper.top).toBeGreaterThan(145)
  expect(upper.left + tip.width).toBeLessThanOrEqual(portrait.width)

  const lower = tooltipPosition({ top: 650, bottom: 805 }, 5, tip, portrait, true)
  expect(lower.top + tip.height).toBeLessThan(650)
  expect(lower.left).toBeGreaterThanOrEqual(0)

  const side = tooltipPosition({ top: 130, bottom: 260 }, 600, tip, landscape, true)
  expect(side.left + tip.width).toBeLessThan(600)
  expect(side.top + tip.height).toBeLessThanOrEqual(landscape.height)
})

test('the cursor fills only missing series where the chart draws a line', () => {
  const history = [bucket(0, -3000), bucket(5000, null), bucket(10000, 1000)]
  const direct = { solar: 0, home: 7880, battery: null, grid: null, soc: 75 }
  const traces = buildTraces(history, 5000, 5000, 15000)
  const cursor = cursorReadings(direct, traces, 10000)

  expect(cursor.values).toEqual({ ...direct, grid: -1000 })
  expect([...cursor.estimates]).toEqual(['grid'])
  expect(direct.grid).toBeNull()
  expect(cursorReadings({ ...direct, grid: 0 }, traces, 10000).values.grid).toBe(0)

  const gap = cursorReadings(null, buildTraces(history, 5000, 1000, 15000), 10000)
  expect(gap.values.grid).toBeNull()
  expect(gap.estimates.size).toBe(0)
})
