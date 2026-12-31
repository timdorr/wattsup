import { expect, test } from 'vitest'

import { clock, evening, hour, minute } from './clock'
import { applyPlans, calendar } from './page'
import { projection, type Preview } from './preview'
import { validateSite } from './config'

test('Eastern upcoming evening advances at 23:00 and stays put across midnight', () => {
  const at = evening('2026-12-31')
  expect(calendar(at - 1).nights[0].date).toBe('2026-12-31')
  expect(calendar(at).nights.map((n) => n.date)).toEqual([
    '2027-01-01',
    '2027-01-02',
    '2027-01-03',
  ])
  expect(calendar(at + hour).nights).toEqual(calendar(at).nights)
  expect(calendar(at + hour).history.at(-1)?.date).toBe('2026-12-31')
  expect(calendar(evening('2026-03-07') - 1).nights[0].morning).toBe(28)
  expect(calendar(evening('2026-10-31') - 1).nights[0].morning).toBe(36)
})

test('official first night supersedes previews, subsequent projections start with its end SOC', () => {
  const start = evening('2026-12-29')
  const now = start - 3 * minute
  const { nights } = calendar(now)
  const solar = Array(288).fill(0)
  const home = Array(288).fill(0.2)
  const old = projection(start, solar, home, 70, 65, now - hour, 'preview')
  const current = projection(start, solar, home, 70, 95, now, 'official')
  const preview: Preview = {
    model: 'IFS',
    asOf: old.asOf,
    plans: [old, old, null],
    later: [{ solar, home }],
    run: start - 8 * hour,
    failures: [],
  }
  applyPlans(now, nights, [preview], { IFS: current })
  expect(nights[0].plans.IFS?.target).toBe(95)
  expect(nights[1].plans.IFS?.curve[0]).toBe(current.curve.at(-1))
  expect(nights[1].plans.IFS?.curve).toHaveLength(clock(clock(start).end).slots.length / 3 + 1)
  expect(nights[2].plans.IFS).toBeUndefined()
  expect(nights[0].plans.HRRR).toBeUndefined()
  expect(JSON.stringify(nights)).not.toMatch(/failures|later|run|latitude/)

  // Separate requests receive newly decoded objects with the same immutable identity.
  const repeated = calendar(now + 1000).nights
  applyPlans(now + 1000, repeated, [structuredClone(preview)], {
    IFS: structuredClone(current),
  })
  expect(repeated[1].plans.IFS?.curve).toBe(nights[1].plans.IFS?.curve)

  const changed = calendar(now).nights
  const other = { ...current, asOf: now - 1000, curve: [70, 72] }
  applyPlans(now, changed, [preview], { IFS: other })
  expect(changed[1].plans.IFS?.curve[0]).toBe(72)

  const newer = calendar(now).nights
  applyPlans(now, newer, [{ ...preview, asOf: now - minute, plans: [old, null, old] }], {
    IFS: current,
  })
  expect(newer[1].plans.IFS).toBeUndefined()
  expect(newer[2].plans.IFS).toBeUndefined()

  const stale = calendar(now).nights
  applyPlans(now, stale, [{ ...preview, asOf: now - 5 * hour }], { IFS: current })
  expect(stale[0].plans.IFS?.target).toBe(current.target)
  expect(stale[1].plans.IFS).toBeUndefined()
})

test('a missing private site is a configuration error', () => {
  expect(() => validateSite(undefined)).toThrow('Invalid shadow site')
})

test('public history strips internal fields at each level and keeps unavailable settings null', async () => {
  const { publicHistory } = await import('./page')
  const sample = {
    target: 68,
    minimum: 25,
    solar: 100,
    home: 120,
    unrelated: 'private',
    basis: 'private',
  }
  const row = {
    date: '2026-06-15',
    measured: { ...sample, target: null },
    forecasts: { IFS: sample, other: sample },
    runs: 'private',
  }
  const display = publicHistory(row)
  expect(display.measured?.target).toBeNull()
  expect(display.forecasts.IFS?.target).toBe(68)
  expect(JSON.stringify(display)).not.toContain('private')
})
