import { expect } from '@playwright/test'

import { test } from './browser.ts'

for (const prefix of ['', '/wattsup']) {
  test(`native read-only routes at ${prefix || '/'}`, async ({ request, feed }) => {
    const at = feed.current().reading!.at
    const paths = ['/api/v1/status', '/events', '/observation?range=5m&at=' + at]

    for (const path of paths) {
      const head = await request.head(prefix + path)
      expect(head.status()).toBe(200)
      expect(head.headers()['cache-control']).toContain('no-store')
      expect(await head.text()).toBe('')

      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const rejected = await request.fetch(prefix + path, { method })
        expect(rejected.status()).toBe(405)
        expect(rejected.headers().allow).toBe('GET, HEAD')
      }
    }

    const status = await request.get(prefix + '/api/v1/status')
    expect(status.status()).toBe(200)
    expect(status.headers()['cache-control']).toBe('no-store')
    expect(await status.json()).toMatchObject({ status: 'live', solar_w: 18400 })

    const point = await request.get(prefix + '/observation?range=5m&at=' + at)
    expect(point.headers()['cache-control']).toBe('no-store')
    expect(await point.json()).toEqual(feed.observation(at))

    for (const params of [
      'range=30d&at=123',
      'range=3h&at=bad',
      'range=1h&range=5m&at=1',
      'range=5m&at=1&at=2',
      'range=1h&at=0',
      'at=1',
    ]) {
      const error = await request.get(prefix + '/observation?' + params)
      expect(error.status()).toBe(400)
      expect(error.headers()['cache-control']).toBe('no-store')
    }
  })
}

test('signed watts become magnitudes, independent of utility availability', async ({
  feed,
  request,
}) => {
  const status = async () => (await request.get('/api/v1/status')).json()
  const sample = feed.current()
  sample.grid.state = 'unknown'

  expect(await status()).toEqual({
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
  expect(await status()).toMatchObject({
    status: 'partial',
    battery_w: null,
    battery_direction: null,
    grid_w: 0,
    grid_direction: 'idle',
  })
})

test('outages can be live and survive a loss of data without stale values', async ({
  feed,
  request,
}) => {
  feed.show('outage')
  const status = async () => (await request.get('/api/v1/status')).json()
  const sample = feed.current()
  const since = new Date(sample.grid.since!).toISOString()
  expect(await status()).toMatchObject({
    status: 'live',
    battery_direction: 'discharging',
    grid_w: null,
    grid_direction: null,
    grid_state: 'down',
    grid_outage_since: since,
  })

  sample.now += sample.staleMs + 1
  const stale = await status()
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
  expect(await status()).toEqual(stale)
})
