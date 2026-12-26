import { describe, expect, test } from 'vitest'

import { chargeColor, defaultThresholds, powerColor } from '../thresholds.ts'

import { parseSite, readSite } from './site.ts'

describe('live reading colors', () => {
  // The signed boundary identifies the direction. Check the smaller magnitude
  // immediately before it as well as the first value of the new band.
  test.each([
    ['Solar', 5_000, 'orange', 'yellow'],
    ['Solar', 10_000, 'yellow', 'lime'],
    ['Solar', 20_000, 'lime', 'green'],
    ['Solar', 30_000, 'green', 'cyan'],
    ['Home', 10_000, 'green', 'yellow'],
    ['Home', 17_500, 'yellow', 'orange'],
    ['Home', 25_000, 'orange', 'red'],
    ['Battery', -5_000, 'mint', 'green'],
    ['Battery', -15_000, 'green', 'cyan'],
    ['Battery', 5_000, 'yellow', 'orange'],
    ['Battery', 15_000, 'orange', 'red'],
    ['Grid', -7_500, 'mint', 'green'],
    ['Grid', -15_000, 'green', 'cyan'],
    ['Grid', 7_500, 'lemon', 'yellow'],
    ['Grid', 15_000, 'yellow', 'orange'],
    ['Grid', 25_000, 'orange', 'red'],
  ] as const)('%s at %i W', (channel, boundary, before, after) => {
    const previous = boundary - Math.sign(boundary)
    expect(powerColor(channel, previous)).toBe('text-reading-' + before)
    expect(powerColor(channel, boundary)).toBe('text-reading-' + after)
  })

  test('zero solar and idle flows are neutral, while zero consumption is low', () => {
    expect(powerColor('Solar', 0)).toBe('text-reading-neutral')
    expect(powerColor('Solar', 1)).toBe('text-reading-orange')
    expect(powerColor('Home', 0)).toBe('text-reading-green')
    expect(powerColor('Battery', 0)).toBe('text-reading-neutral')
    expect(powerColor('Grid', 0)).toBe('text-reading-neutral')
  })

  test('missing readings never receive a live color', () => {
    for (const channel of ['Solar', 'Home', 'Battery', 'Grid'] as const) {
      expect(powerColor(channel, null)).toBe('text-reading-neutral')
    }

    expect(chargeColor(null)).toBe('text-reading-neutral')
  })

  test('charge colors use the unrounded percentage', () => {
    expect(chargeColor(0)).toBe('text-reading-red')
    expect(chargeColor(19.99)).toBe('text-reading-red')
    expect(chargeColor(20)).toBe('text-reading-yellow')
    expect(chargeColor(49.99)).toBe('text-reading-yellow')
    expect(chargeColor(50)).toBe('text-reading-green')
    expect(chargeColor(100)).toBe('text-reading-green')
  })
})

describe('display preferences in the site profile', () => {
  const site = readSite('site.example.json')

  test('older profiles and individual overrides keep the other defaults', () => {
    const original = { ...site }
    delete original.thresholds
    expect(parseSite(original).thresholds ?? defaultThresholds).toEqual(defaultThresholds)

    const thresholds = { chargingW: [1000, 2000], socPct: [30, 60] }
    const custom = parseSite({ ...site, thresholds })

    expect(custom.thresholds).toEqual({ ...defaultThresholds, ...thresholds })
    expect(powerColor('Battery', -2000, custom.thresholds)).toBe('text-reading-cyan')
    expect(powerColor('Battery', 2000, custom.thresholds)).toBe('text-reading-yellow')
    expect(chargeColor(25, custom.thresholds)).toBe('text-reading-red')
  })

  test.each([
    { chargingW: [100, 100] },
    { homeW: [500, 100, 200] },
    { importingW: [10, 20] },
    { exportingW: [10, 20, 30] },
    { dischargingW: [10, Infinity] },
    { solarW: [0, 10, 20, 30] },
    { socPct: [50, 101] },
    { typo: [10, 20] },
  ])('rejects malformed overrides %j', (thresholds) => {
    expect(() => parseSite({ ...site, thresholds })).toThrow()
  })
})
