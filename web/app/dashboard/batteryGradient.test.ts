import { expect, test } from 'vitest'

import { defaultThresholds } from '../../thresholds'

import { batteryGradient } from './batteryGradient'

test.each([12_000, 16_000, 60_000])('anchors colors to watts at a ±%i W scale', (limit) => {
  const y = (watts: number) => 87.5 * (1 - watts / limit)
  const { y1, y2, stops } = batteryGradient(defaultThresholds, y)
  const levels = [15_000, 5_000, 1250, 0, -1250, -5000, -15_000]
  const bands = ['red', 'orange', 'yellow', 'neutral', 'mint', 'green', 'cyan']

  for (const [i, stop] of stops.entries()) {
    const position = y1 + stop.offset * (y2 - y1)
    expect(position).toBeCloseTo(y(levels[i]))
    expect(stop.color).toBe('text-reading-' + bands[i])
  }
})

test('a site can change the charge and discharge scales independently', () => {
  const y = (watts: number) => 100 - watts / 200
  const gradient = batteryGradient(
    {
      ...defaultThresholds,
      chargingW: [2000, 6000],
      dischargingW: [3000, 18000],
    },
    y,
  )

  expect(gradient.y1).toBe(y(18000))
  expect(gradient.y2).toBe(y(-6000))
  expect(gradient.stops[3]).toEqual({ offset: 0.75, color: 'text-reading-neutral' })
})
