import { expect, test } from 'vitest'

import { batteryMode } from './batteryMode'

const charging = { battery: -2500, home: 6000, soc: 65 }

test.each([
  [6000, 9000, -2800, 'unknown'], // Most of the surplus was exported.
  [4000, 6100, 300, 'solar'], // Small import and load skew.
  [15000, 16750, 750, 'mixed'], // A large load cannot hide grid assistance.
  [6000, 3000, 5500, 'ac'],
  [null, 9000, 100, 'unknown'],
] as const)('accounts for load %s W, solar %s W and grid %s W', (home, solar, grid, mode) => {
  expect(batteryMode({ ...charging, home, solar, grid }, 100)).toBe(mode)
})

test('direction uses the configured deadband even without source measurements', () => {
  const row = { ...charging, solar: null, grid: null }
  for (const battery of [-150, -1, 0, 1, 150]) {
    expect(batteryMode({ ...row, battery }, 150)).toBe('idle')
  }

  expect(batteryMode({ ...row, battery: 151 }, 150)).toBe('discharge')
  expect(batteryMode({ ...row, battery: null }, 150)).toBe('unknown')
})
