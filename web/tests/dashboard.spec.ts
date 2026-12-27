import { resolve } from 'node:path'

import { expect, test } from '@playwright/test'
import { createServer } from 'vite'

test('the dashboard, live stream and status API share readings at both mounts', async ({
  page,
  request,
}) => {
  const server = await createServer({
    resolve: { alias: { '../server/telemetry.server': resolve('tests/fixtures.ts') } },
    server: { host: '127.0.0.1', port: 0, watch: null },
  })

  try {
    await server.listen()
    const origin = new URL(server.resolvedUrls!.local[0]).origin

    for (const mount of [origin, origin + '/wattsup']) {
      const live = page.waitForResponse(mount + '/events?range=1h')
      await page.goto(mount)
      await live

      await expect(page.getByText('18.4', { exact: true })).toBeVisible()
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
