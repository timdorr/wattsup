import { describe, expect, it } from 'vitest'

import type { Bucket } from '../../model'

import { curve, interpolatedValue, trace } from './geometry'
import { buildTraces } from './series'

function bucket(at: number, grid: number | null): Bucket {
  const values = { grid, home: null, solar: null, battery: null, soc: null }

  return { at, ...values, min: { ...values }, max: { ...values } }
}

function plot(history: Bucket[], gapMs = 0) {
  return trace(
    buildTraces(history, 20_000, gapMs, Infinity).grid,
    (at) => at / 1000,
    (watts) => 50 - watts,
    100,
  )
}

function bezier(a: number, b: number, c: number, d: number, t: number) {
  const s = 1 - t
  return a * s ** 3 + 3 * b * t * s ** 2 + 3 * c * s * t ** 2 + d * t ** 3
}

describe('monotone curves', () => {
  it.each([
    [0, 1, 99, 100, 100, 0],
    [-50, -1, 1, 70, 2, -15],
    [15, 0, 0, -20, 0, 5],
  ])(
    'passes through readings from %i without overshoot or extra zero crossings',
    (...values) => {
      const times = [0, 15, 16, 22, 35, 90]
      const points = values.map((y, i) => ({ x: times[i], y }))
      const { line, fill } = curve(points, 0)
      const [first, ...segments] = line.split('C')

      expect(first).toBe(`M0 ${values[0]}`)
      expect(segments).toHaveLength(values.length - 1)
      expect(fill).toBe(line + 'V0H0Z')

      for (const [i, segment] of segments.entries()) {
        const [, b, , c, x, d] = segment.split(' ').map(Number)
        const a = values[i]
        expect({ x, y: d }).toEqual(points[i + 1])

        // Each pair must be monotone, even with very uneven observation times.
        let previous = a
        for (let step = 1; step <= 100; step++) {
          const value = bezier(a, b, c, d, step / 100)
          const delta = value - previous
          if (a === d) expect(value).toBeCloseTo(a)
          else expect(delta * Math.sign(d - a)).toBeGreaterThanOrEqual(-1e-9)
          previous = value
        }
      }
    },
  )

  it('does not generate an infinite slope when adjacent points share a pixel', () => {
    const { line } = curve(
      [
        { x: 2, y: 3 },
        { x: 2, y: 8 },
        { x: 3, y: 9 },
      ],
      0,
    )
    expect(line).not.toMatch(/NaN|Infinity/)
  })
})

describe('history traces', () => {
  it('breaks both paths across empty or omitted buckets, preserving real zeroes', () => {
    const result = plot([
      bucket(0, 0),
      bucket(20_000, 5),
      bucket(40_000, null),
      bucket(60_000, 0),
      bucket(100_000, -2),
    ])

    expect(result.line).toBe('M20 50C26.667 48.333 33.333 46.667 40 45M80 50h0M120 52h0')
    expect(result.fill).toContain('40 45V100H20ZM80 50h0V100H80ZM120 52h0V100H120Z')
    expect(result.tip).toEqual({ x: 120, y: 52 })
  })

  it('bridges only brief site gaps and never extrapolates from a single observation', () => {
    const rows = [
      bucket(0, null),
      bucket(20_000, 0),
      bucket(40_000, null),
      bucket(60_000, 1),
      bucket(80_000, null),
    ]
    expect(plot(rows, 19_999).line).toBe('M40 50h0M80 49h0')

    const result = plot(rows, 20_000)
    expect(result.line).toBe('M40 50C53.333 49.667 66.667 49.333 80 49')
    expect(result.tip).toBeNull()
    expect(plot([bucket(0, 0), bucket(80_000, 0)], Infinity).line).toBe('M20 50h0M100 50h0')
  })

  it('places extrema at the representative timestamp without inventing an order', () => {
    const crossing = bucket(0, 0)
    crossing.measuredAt = { grid: 13_200 }
    crossing.min.grid = -10
    crossing.max.grid = 25

    const result = plot([crossing, bucket(20_000, null)])
    expect(result.line).toBe('M13.2 50h0')
    expect(result.spikes).toBe('M13.2 60V25')
  })
})

describe('hover interpolation', () => {
  it('matches the displayed Bézier through unevenly timed measurements', () => {
    const rows = [bucket(0, 0), bucket(20_000, 8), bucket(40_000, 10), bucket(60_000, -5)]
    rows[1].measuredAt = { grid: 32_000 }
    const { grid } = buildTraces(rows, 20_000, 0, 80_000)
    const [, , middle] = plot(rows).line.split('C')
    const [, y1, , y2] = middle.split(' ').map(Number)

    for (const t of [0, 0.1, 0.5, 0.75, 1]) {
      const at = 32_000 + t * 28_000
      const expected = 50 - bezier(42, y1, y2, 40, t)
      expect(interpolatedValue(grid, at)).toBeCloseTo(expected, 3)
    }
  })

  it('bridges the same site gaps as the line and ignores disconnected neighbors', () => {
    const rows = [
      bucket(0, 80),
      bucket(60_000, -10),
      bucket(80_000, null),
      bucket(100_000, 10),
      bucket(160_000, -80),
    ]
    const { grid } = buildTraces(rows, 20_000, 20_000, 180_000)
    const read = (at: number) => interpolatedValue(grid, at)

    expect(read(50_000)).toBeNull()
    expect(read(90_000)).toBeCloseTo(-5)
    expect(read(100_000)).toBeCloseTo(0)
    expect(read(150_000)).toBeNull()
    const shorter = buildTraces(rows, 20_000, 19_999, 180_000)
    expect(interpolatedValue(shorter.grid, 100_000)).toBeNull()
  })

  it('keeps real zeroes and never invents values before or after a trace', () => {
    const rows = [bucket(0, null), bucket(20_000, 0), bucket(40_000, null)]
    const { grid, soc } = buildTraces(rows, 20_000, 60_000, 60_000)
    const read = (at: number) => interpolatedValue(grid, at)

    expect(read(39_999)).toBeNull()
    expect(read(40_000)).toBe(0)
    expect(read(40_001)).toBeNull()

    expect(interpolatedValue(buildTraces([], 20_000, 0, 0).grid, 0)).toBeNull()
    expect(interpolatedValue(soc, 40_000)).toBeNull()
  })

  it('clips a partially filled final bucket to the end of the plotted window', () => {
    const rows = [bucket(0, 0), bucket(20_000, 16)]
    const { grid } = buildTraces(rows, 20_000, 0, 30_000)
    const read = (at: number) => interpolatedValue(grid, at)

    expect(read(25_000)).toBeCloseTo(8)
    expect(read(30_000)).toBe(16)
    expect(read(30_001)).toBeNull()
  })
})
