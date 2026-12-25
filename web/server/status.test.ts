import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test } from 'vitest'

import { demo } from './demo.ts'
import { status, statusResponse } from './status.ts'

test('clients authenticate independently and revocation takes effect without restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'clients-'))
  const file = join(directory, 'tokens')
  const phone = randomBytes(32).toString('hex')
  const widget = randomBytes(32).toString('hex')
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')

  const snapshot = demo()

  function get(authorization = '') {
    const request = new Request('https://example.test/api/v1/status', {
      headers: { authorization },
    })
    return statusResponse(request, () => snapshot, file)
  }

  try {
    writeFileSync(file, `phone ${hash(phone)}\nwidget ${hash(widget)}\n`)

    expect(get().status).toBe(401)
    expect(get(phone).status).toBe(401)
    expect(get('Bearer ' + phone).status).toBe(200)
    expect(get('Bearer ' + widget).headers.get('Cache-Control')).toBe('no-store')

    writeFileSync(file, 'widget ' + hash(widget))
    expect(get('Bearer ' + phone).status).toBe(401)
    expect(get('Bearer ' + widget).status).toBe(200)

    snapshot.reading = null
    snapshot.grid.lastGood = null
    expect(get('Bearer ' + widget).status).toBe(503)
  } finally {
    rmSync(directory, { recursive: true })
  }
})

test('signed watts become magnitudes, independent of utility availability', () => {
  const sample = demo()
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
  const sample = demo('outage')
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
