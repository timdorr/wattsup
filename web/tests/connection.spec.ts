import { once } from 'node:events'

import { expect, test } from '@playwright/test'
import { createWaypointServer } from '@reduxjs/waypoint-server'

import { startRuntime } from '../runtime.server.ts'
import { demo } from '../server/demo.ts'
import { createEvents } from '../server/events.ts'

test('a silent stream expires locally and wake replaces history and live readings', async ({
  page,
}) => {
  // Keep the real route, client store and SSE transport. Supply a paused feed
  // in this worker only, without a database or incident evaluator.
  process.env.WATTSUP_DEMO = '1'
  const fixture = startRuntime()
  const source = createEvents()
  let current = { ...demo('dip'), demo: false }
  fixture.snapshot = () => current
  fixture.events = (signal) => source.connect(signal, current)

  const server = await createWaypointServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP port')

  try {
    await page.clock.install({ time: current.now })
    const connected = page.waitForResponse((response) =>
      response.url().endsWith('/wattsup/events?range=1h'),
    )
    await page.goto(`http://127.0.0.1:${address.port}/wattsup`)
    await connected
    await expect(page.getByText('Importing')).toBeVisible()

    await page.clock.fastForward(61_000)
    await expect(page.getByText('Reconnecting')).toBeVisible()
    await expect(page.getByText('N/A')).toHaveCount(3)
    await expect(page.getByText('Last import 3.3 kW')).toBeVisible()

    current = { ...demo('normal'), demo: false }
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    await expect(page.getByText('Exporting')).toBeVisible()
    await expect(page.getByText('Live')).toBeVisible()
    await expect(page.getByText('12:30', { exact: true })).toBeVisible()
  } finally {
    server.close()
    server.closeAllConnections()
    await fixture.close()
  }
})
