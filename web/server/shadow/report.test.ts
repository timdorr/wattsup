import { expect, test } from 'vitest'

import type { Settlement } from './evaluation'
import { summarize } from './report'

function day(n: number, cloudy = false): Settlement {
  function decision(cost: number, hours: number) {
    return {
      target: 91,
      charges: cost - 1,
      inventory: 1,
      cost,
      penalty: 0.5,
      imports: 7,
      exports: 10,
      below30_h: hours,
      min_soc: 20,
      end_soc: 40,
    }
  }
  function trial(cost: number) {
    return {
      status: 'ready' as const,
      solar: { error: -2, mae_kw: 3, timing_min: n === 1 ? null : -20 },
      home: { error: n, mae_kw: 5, timing_min: null },
      low: decision(cost, 2),
      high: decision(cost + 1, 0),
    }
  }
  return {
    day: '2026-02-0' + n,
    status: 'complete',
    partly_cloudy: cloudy,
    weather: { A: trial(n), IFS: trial(n + 1), HRRR: trial(n + 2), RRFS: trial(n + 3) },
    manual: n === 1 ? decision(9, 3) : null,
    measured: {
      charges: 9,
      inventory: 1,
      cost: 10,
      imports: 7,
      exports: 10,
      below30_h: 2,
      min_soc: 20,
      end_soc: 40,
    },
  }
}

test('pair only complete ready dates, and retain a matched stable manual subset', () => {
  const records = [day(1), day(2, true), day(3, true), day(4, true), day(5)]
  records[2].weather!.RRFS = { status: 'provisional' }
  delete records[3].weather!.IFS
  records[4].weather!.HRRR = { status: 'unavailable' }
  records.push(
    { day: '2026-02-06', status: 'missed' },
    { day: '2026-02-07', status: 'invalid' },
  )
  const text = summarize(records).replace(/\s+/g, ' ')
  expect(text).toContain('complete 5 | missed 1 | invalid 1')
  expect(text).toContain('Partly cloudy PV proxy on 3 complete days')
  const [all, cloudy] = text.split('All providers, partly cloudy')
  expect(all).toContain('RRFS 4 1 0')
  expect(all).toContain('matched days 2 | stable manual targets 1')
  expect(cloudy).toContain('matched days 1 | stable manual targets 0')
  expect(cloudy).not.toContain('Manual sim')
  expect(all).toContain('RRFS 2.00 -2.00 3.00 20.0 1 1.50 +1.50 5.00')
  expect(all).toContain('RRFS low 7.00 +2.00 9.00 1.00 14.0 20.0 4.00')
  expect(all).toContain('Stable manual subset only (n=1)')
  expect(all).toContain('IFS 2 +4.00 +0.00 +4.00 +0.00')
  expect(all).toContain('Manual sim 1 -5.00 -1.00 -4.00 -3.00')
})

test('keep comparisons during RRFS warmup separate and leave private choices out', () => {
  const only = day(1)
  only.weather!.RRFS!.status = 'provisional'
  const text = summarize([only])
  expect(text).toContain('All providers | matched days 0')
  expect(text).toContain('A, IFS, HRRR only | matched days 1')
  expect(text).not.toContain('RRFS minus')
  expect(text).not.toContain('91')
  expect(summarize([])).toContain('matched days 0')
  expect(() => summarize([only, only])).toThrow(/one evaluation/)
})

test('undefined centroids break only timing pairs, and provisional prices are flagged', () => {
  const first = day(1)
  first.provisional_rates = true
  first.weather!.A!.solar!.timing_min = 60
  const text = summarize([first, day(2)])
  expect(text).toContain('Provisional pricing')
  expect(text.replace(/\s+/g, ' ')).toContain('A 2.00 -2.00 3.00 20.0 1')
  expect(summarize([day(2)])).not.toContain('Provisional pricing')
})
