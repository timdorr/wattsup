import { describe, expect, it } from 'vitest'

import type { Bucket } from '../../model'

import { trace } from './geometry'

function bucket(at: number, grid: number | null): Bucket {
  const values = { grid, home: null, solar: null, battery: null, soc: null }

  return { at, ...values, min: { ...values }, max: { ...values } }
}

function plot(history: Bucket[]) {
  return trace(
    history,
    'grid',
    (at) => at / 1000,
    (watts) => 50 - watts,
    100,
    20_000,
  )
}

describe('history traces', () => {
  it('breaks the line and area at a missing value or time interval', () => {
    const result = plot([
      bucket(0, 0),
      bucket(20_000, 5),
      bucket(40_000, null),
      bucket(60_000, 0),
      bucket(100_000, -2),
    ])

    expect(result.line).toBe('M20 50L40 45M80 50h0M120 52h0')
    expect(result.fill).toBe('M20 50L40 45V100H20ZM80 50V100H80ZM120 52V100H120Z')
    expect(result.tip).toEqual({ cx: 120, cy: 52 })
  })

  it('shows the range within a bucket and removes a stale endpoint', () => {
    const crossing = bucket(0, 0)
    crossing.min.grid = -10
    crossing.max.grid = 25

    const result = plot([crossing, bucket(20_000, null)])
    expect(result.spikes).toBe('M20 60.0V25.0')
    expect(result.tip).toBeNull()
  })
})
