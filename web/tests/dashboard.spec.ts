import { resolve } from 'node:path'

import { expect, test } from '@playwright/test'
import { createServer, isRunnableDevEnvironment } from 'vite'

import type { Overnight } from '../app/model'

import { snapshot } from './fixtures'

function fixtureServer() {
  return createServer({
    resolve: { alias: { '../server/telemetry.server': resolve('tests/fixtures.ts') } },
    server: { host: '127.0.0.1', port: 0, watch: null },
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

test('the overnight target updates over the live stream without a prediction', async ({
  page,
}) => {
  const server = await fixtureServer()

  try {
    await server.listen()
    const live = page.waitForResponse(/\/events\?range=1h$/)
    await page.goto(server.resolvedUrls!.local[0])
    await live

    // Publish from the same module instance that owns the open SSE connection.
    const { rsc } = server.environments
    if (!isRunnableDevEnvironment(rsc)) throw new Error('Missing Waypoint RSC runner')
    const { publish } =
      await rsc.runner.import<typeof import('../server/events')>('/server/events.ts')
    const initial = snapshot('1h')
    let now = initial.now

    function send(overnight: Overnight) {
      now += 1000
      publish(() => ({ ...initial, now, overnight }))
    }

    const target = page.getByRole('button', { name: /Overnight target/ })
    const schedule = {
      state: 'ready' as const,
      targetSoc: 85,
      permitted: true,
      startMinute: 23 * 60 + 15,
      endMinute: 7 * 60,
      observedAt: now,
      expiresAt: now + 180_000,
    }

    send(schedule)
    await expect(target).toHaveText('85%')
    await target.focus()
    await expect(page.getByRole('tooltip')).toContainText('11:15 PM – 7 AM')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('tooltip')).toBeHidden()

    send({ ...schedule, targetSoc: 95 })
    await expect(target).toHaveText('95%')

    send({ state: 'stale' })
    await expect(target).toHaveText('Stale')
  } finally {
    await page.close()
    await server.close()
  }
})
