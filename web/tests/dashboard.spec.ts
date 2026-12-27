import type { ServerResponse } from 'node:http'
import { resolve } from 'node:path'

import { expect, test } from '@playwright/test'
import { createServer, type Plugin } from 'vite'

import type { BatteryPrediction, Overnight, Update } from '../app/model'

import { snapshot } from './fixtures'

function fixtureServer(plugins: Plugin[] = []) {
  return createServer({
    resolve: { alias: { '../server/telemetry.server': resolve('tests/fixtures.ts') } },
    server: { host: '127.0.0.1', port: 0, watch: null },
    plugins,
  })
}

test('the dashboard, live stream and status API share readings at both mounts', async ({
  page,
  request,
}) => {
  const server = await fixtureServer()

  try {
    await server.listen()
    const origin = new URL(server.resolvedUrls!.local[0]).origin

    for (const mount of [origin, origin + '/wattsup']) {
      const live = page.waitForResponse(mount + '/events?range=1h')
      await page.goto(mount)
      await live

      await expect(page.getByText('18.4', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: /Overnight target/ })).toHaveCount(0)
      await page.getByLabel('History range').selectOption('3h')
      await expect(page).toHaveURL(/range=3h/)

      const status = await request.get(mount + '/api/v1/status')
      expect(await status.json()).toMatchObject({
        status: 'live',
        solar_w: 18400,
        battery_direction: 'charging',
        grid_direction: 'exporting',
      })
    }
  } finally {
    await page.close()
    await server.close()
  }
})

test.describe('overnight readback', () => {
  test.use({ hasTouch: true })

  test('the target updates independently of the prediction over an open stream', async ({
    page,
  }) => {
    let stream: ServerResponse
    const server = await fixtureServer([
      {
        name: 'fixture-events',
        configureServer({ middlewares }) {
          middlewares.use('/events', (_request, response) => {
            response.writeHead(200, { 'Content-Type': 'text/event-stream' })
            response.flushHeaders()
            stream = response
          })
        },
      },
    ])

    try {
      await server.listen()
      const live = page.waitForResponse(/\/events\?range=1h$/)
      await page.goto(server.resolvedUrls!.local[0])
      await live

      const initial = snapshot('1h')
      let now = initial.now

      function send(overnight: Overnight, prediction: BatteryPrediction) {
        now += 1000
        const event: Update = {
          ...initial,
          reset: now === initial.now + 1000,
          now,
          overnight,
          prediction,
          first: initial.history[0].at,
        }
        stream.write('data: ' + JSON.stringify(event) + '\n\n')
      }

      const target = page.getByRole('button', { name: /Overnight target/ })
      const details = page.getByRole('tooltip')
      const schedule = {
        state: 'ready' as const,
        targetSoc: 85,
        permitted: true,
        startMinute: 23 * 60 + 15,
        endMinute: 7 * 60,
        observedAt: now,
        expiresAt: now + 180_000,
      }

      send(schedule, { state: 'unavailable' })
      await expect(target).toHaveAccessibleName('Overnight target 85%')
      await expect(target).toHaveText('85%', { useInnerText: true })
      await target.focus()
      await expect(details).toContainText('11:15 PM – 7 AM')
      await page.keyboard.press('Escape')
      await expect(details).toBeHidden()

      const startsAt = new Date(initial.now).setUTCHours(23, 0, 0, 0)
      send(
        { ...schedule, startMinute: 23 * 60 },
        {
          state: 'discharging',
          targetSoc: 20,
          averagePowerKw: 6,
          remainingKwh: 54,
          hoursRemaining: 9,
          gridCharge: { startsAt, projectedSoc: 20, marginHours: -1.5 },
        },
      )
      await expect(page.getByText('20% at 11p (1:30 short)')).toBeVisible()

      send(
        { ...schedule, targetSoc: 95 },
        {
          state: 'charging',
          targetSoc: 100,
          averagePowerKw: -10,
          remainingKwh: 22,
          hoursRemaining: 2.2,
        },
      )
      await expect(target).toContainText('95%')
      const forecast = page.getByRole('button', { name: '2h 12m to full' })
      await forecast.hover()
      await expect(details).toContainText('22.0 kWh')

      await page.setViewportSize({ width: 390, height: 844 })
      send({ ...schedule, permitted: false }, { state: 'holding' })
      await expect(target).toHaveAccessibleName(/AC charging disabled/)
      await target.tap()
      await expect(details).toContainText('Disabled')
      await page.getByRole('heading', { name: 'Battery level' }).tap()
      await expect(details).toBeHidden()

      send({ state: 'stale' }, { state: 'unavailable' })
      await expect(target).toContainText('Stale')
      await expect(target).not.toContainText('%')
    } finally {
      await page.close()
      await server.close()
    }
  })
})
