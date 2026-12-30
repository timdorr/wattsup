import { expect, test } from 'vitest'

import { evening } from './clock.ts'
import { evaluate, inventory, prices, trajectory } from './dispatch.ts'

function profile(bins: number) {
  const solar = Array.from(
    { length: bins },
    (_, i) => Math.max(0, Math.sin(((i - 96) * Math.PI) / 144)) * 2.5,
  )
  const home = solar.map((_, i) => 0.65 + 0.22 * Math.cos((i * Math.PI) / 48))
  return { solar, home }
}

// Synthetic trajectories from the original simulator, settled against the starting SOC.
test.each([
  ['2026-03-07', 276, 31, -1.7596832219609535, 85.2031438519882, 49],
  ['2026-05-31', 288, 25, -0.5511938393784659, 78.47654412233992, 50],
  ['2026-07-01', 288, 25, -0.5521913548437016, 78.47654412233992, 50],
  ['2026-10-31', 300, 20, 0.06906798742138243, 71.70693720904458, 51],
])(
  'dispatch and inventory across DST and tariff boundaries on %s',
  (date, bins, target, cost, final, lowBins) => {
    const start = evening(date)
    const { solar, home } = profile(bins)
    const result = evaluate(start, solar, home, 64.5)
    expect(result.low).toBe(target)
    expect(result.high).toBe(target)
    expect(result.options).toHaveLength(81)
    const best = result.options[target - 20]
    expect(best.target).toBe(target)
    expect(best.cost).toBeCloseTo(cost, 11)
    expect(best.cost).toBe(best.charges + inventory(64.5, best.end_soc, start))
    expect(best.end_soc).toBeCloseTo(final, 11)
    expect(best.below30_h).toBeCloseTo(lowBins / 12, 12)
  },
)

test('discharge, DC charging and export follow the five-minute reference', () => {
  const { solar, home } = profile(288)
  const trace = trajectory(evening('2026-07-01'), solar, home, 64.5, 25)
  expect(trace.soc[0]).toBeCloseTo(63.91821082688393, 11)
  expect(trace.discharge[0]).toBeCloseTo(0.8846918882072257, 11)
  expect(trace.soc[116]).toBeCloseTo(21.165982467200706, 11)
  expect(trace.charge[116]).toBeCloseTo(0.35770254919802774, 11)
  expect(trace.imported[116]).toBeCloseTo(0.020502182487037585, 11)
  expect(trace.soc[230]).toBe(100)
  expect(trace.exported[230]).toBeCloseTo(0.05480911269421057, 11)
})

test('actual discrete ties, no discharge to grid and provisional pricing', () => {
  const start = evening('2026-12-31')
  const solar = Array.from({ length: 288 }, (_, i) => (i >= 96 && i < 216 ? 5 : 0))
  const result = evaluate(
    start,
    solar,
    solar.map(() => 0.2),
    90,
  )
  expect(result).toMatchObject({ low: 20, high: 77, provisional_rates: true })
  expect(result.options[0].cost).toBe(result.options[57].cost)
  expect(result.options[58].cost).toBeGreaterThan(result.options[0].cost + 1e-9)
  expect(result.options[0].min_soc).toBeGreaterThan(20)
  expect(result.options[0].exports).toBeGreaterThan(0)
})

test('overnight rate and SOC constraints bind even for unreachable requests', () => {
  const start = evening('2026-06-10')
  const solar = Array<number>(288).fill(0)
  const home = solar.map(() => 8)
  const discharge = trajectory(start, solar, home, 50, 20)
  const charge = trajectory(start, solar, home, 50, 100)
  expect(discharge.soc[0]).toBeCloseTo(50 - 42 / 12 / (0.99 * 1.536), 11)
  expect(charge.soc[0]).toBeCloseTo(50 + ((19 / 12) * 0.93) / 1.536, 11)
  const low = evaluate(start, solar, home, 20).options[0]
  expect(low).toMatchObject({
    exports: 0,
    inventory: 0,
    min_soc: 20,
    end_soc: 20,
    below30_h: 24,
  })
  expect(() => evaluate(start, solar.slice(1), home, 50)).toThrow()
  expect(() => evaluate(start, solar, home, 19)).toThrow()
  solar[15] = NaN
  expect(() => evaluate(start, solar, home, 50)).toThrow()
})

test('seasonal fuel, weekday peaks and observed holidays use local time', () => {
  const schedule = prices(evening('2026-05-31'))
  expect(schedule[0]).toBeCloseTo(0.07539302, 7)
  expect(schedule[12]).toBeCloseTo(0.0705399, 7)
  expect(schedule[8 * 12]).toBeCloseTo(0.17371419, 7)
  expect(schedule[15 * 12]).toBeCloseTo(0.42731366, 7)
  expect(schedule[20 * 12]).toBeCloseTo(0.17371419, 7)
  for (const date of ['2026-07-02', '2026-07-04', '2026-09-06', '2027-07-04']) {
    expect(prices(evening(date))[15 * 12]).toBeCloseTo(0.17371419, 7)
  }
})
