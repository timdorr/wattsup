import { expect, test } from 'vitest'

import { batteryMode } from './batteryMode'

const charging = { battery: -2500, home: 6000, soc: 65 }

test.each([
  [3000, 5500, 'ac'],
  [3000, 3000, 'unknown'],
  [7000, 1500, 'mixed'],
  [9000, -500, 'solar'],
  [9000, -2800, 'unknown'],
  [8400, 100, 'solar'],
  [6000, 2300, 'ac'],
  [7000, 50, 'unknown'],
  [null, 8500, 'unknown'],
  [8500, null, 'unknown'],
] as const)('classifies %s W solar and %s W grid import as %s', (solar, grid, mode) => {
  expect(batteryMode({ ...charging, solar, grid }, 100)).toBe(mode)
})

test('small import and load skew can accompany sustained solar charging', () => {
  const sunny = { ...charging, home: 4000, solar: 6100, grid: 300 }
  expect(batteryMode(sunny, 100)).toBe('solar')

  // A large home load cannot hide material grid assistance.
  const assisted = { ...charging, home: 15000, solar: 16750, grid: 750 }
  expect(batteryMode(assisted, 100)).toBe('mixed')
})

test('a missing load or a small amount of solar is insufficient evidence of solar charging', () => {
  expect(batteryMode({ ...charging, home: null, solar: 9000, grid: 100 }, 100)).toBe('unknown')
  expect(batteryMode({ ...charging, battery: -110, solar: 6020, grid: 0 }, 100)).toBe('unknown')
})

test('direction uses the configured deadband even without source measurements', () => {
  const row = { ...charging, solar: null, grid: null }
  for (const battery of [-150, -1, 0, 1, 150]) {
    expect(batteryMode({ ...row, battery }, 150)).toBe('idle')
  }

  expect(batteryMode({ ...row, battery: 151 }, 150)).toBe('discharge')
  expect(batteryMode({ ...row, battery: null }, 150)).toBe('unknown')
})
