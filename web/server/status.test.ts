import { expect, test } from 'vitest'

import { fixture } from '../tests/fixtures.ts'
import { status, statusResponse } from './status.ts'

test('no usable measurement yet returns an uncached 503', async () => {
  const snapshot = fixture()
  snapshot.reading = null
  snapshot.grid.lastGood = null

  const response = statusResponse(snapshot)
  expect(response.status).toBe(503)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(await response.json()).toEqual({ error: 'No measurement yet' })
})

test('signed watts become magnitudes, independent of utility availability', () => {
  const sample = fixture()
  sample.grid.state = 'unknown'
  expect(status(sample)).toEqual({
    measured_at: new Date(sample.reading!.at).toISOString(),
    status: 'live',
    solar_w: 18400,
    home_w: 6200,
    battery_w: 10000,
    battery_direction: 'charging',
    battery_soc_pct: 78,
    grid_w: 2200,
    grid_direction: 'exporting',
    grid_state: 'unknown',
    grid_outage_since: null,
  })

  sample.reading!.battery = null
  sample.reading!.grid = 0
  expect(status(sample)).toMatchObject({
    status: 'partial',
    battery_w: null,
    battery_direction: null,
    grid_w: 0,
    grid_direction: 'idle',
  })
})

test('outages can be live and survive a loss of data without stale values', () => {
  const sample = fixture('outage')
  const since = new Date(sample.grid.since!).toISOString()
  expect(status(sample)).toMatchObject({
    status: 'live',
    battery_direction: 'discharging',
    grid_w: null,
    grid_direction: null,
    grid_state: 'down',
    grid_outage_since: since,
  })

  sample.now += sample.staleMs + 1
  const stale = status(sample)
  expect(stale).toMatchObject({
    status: 'stale',
    solar_w: null,
    home_w: null,
    battery_w: null,
    battery_soc_pct: null,
    grid_w: null,
    grid_state: 'unknown',
    grid_outage_since: since,
  })

  sample.reading = null
  expect(status(sample)).toEqual(stale)
})
