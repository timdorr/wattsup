import { resolve } from 'node:path'

import { expect, test } from '@playwright/test'
import { createServer, isRunnableDevEnvironment, type ViteDevServer } from 'vite'

let server: ViteDevServer
let origin: string

test.beforeAll(async () => {
  server = await createServer({
    resolve: { alias: { './db': resolve('tests/fixtures.ts') } },
    server: { host: '127.0.0.1', port: 0, watch: null },
  })
  await server.listen()
  origin = new URL(server.resolvedUrls!.local[0]).origin
})

test.afterAll(() => server.close())

test.beforeEach(({ page }) => page.route('https://embed.windy.com/**', (map) => map.abort()))

for (const mount of ['', '/wattsup']) {
  test(`the dashboard and status API share readings at ${mount || '/'}`, async ({
    page,
    request,
  }) => {
    const live = page.waitForResponse(/\/wattsup\/live\?range=1h$/)
    await page.goto(origin + mount)
    await live

    await expect(page.getByText('18.4', { exact: true })).toBeVisible()
    await page.getByLabel('History range').selectOption('3h')
    await expect(page).toHaveURL(/range=3h/)
    await page.waitForResponse(/\/wattsup\/live\?range=3h$/)

    const status = await request.get(origin + mount + '/api/v1/status')
    expect(await status.json()).toMatchObject({
      status: 'live',
      solar_w: 18400,
      battery_direction: 'charging',
      battery_soc_pct: 78,
      grid_direction: 'exporting',
      grid_state: 'up',
      grid_outage_since: null,
    })
  })
}

test('an open page follows new readings and recovers from a lost connection', async ({
  page,
}) => {
  const { rsc } = server.environments
  if (!isRunnableDevEnvironment(rsc)) throw new Error('Missing Waypoint RSC runner')
  const { house } = await rsc.runner.import<typeof import('./fixtures')>('/tests/fixtures.ts')

  await page.clock.install()
  const live = page.waitForResponse(/\/wattsup\/live/)
  await page.goto(origin)
  await live

  const target = page.getByRole('button', { name: /Overnight target/ })
  await expect(target).toHaveText('85%')
  await target.focus()
  await expect(page.getByRole('tooltip')).toContainText('11:15 PM – 7 AM')

  house.solar = 12_300
  await expect(page.getByText('12.3', { exact: true })).toBeVisible()

  const estimate = page.getByRole('button', { name: /to full/ })
  await expect(estimate).toBeVisible()
  house.battery = 16_000
  await expect(page.getByText('Discharging')).toBeVisible()
  await expect(estimate).toBeHidden()
  house.battery = -10_000
  await expect(estimate).toBeVisible()

  house.offline = true
  await expect(page.getByText('Reconnecting')).toBeVisible()
  await expect(page.getByText('12.3', { exact: true })).toBeVisible()
  await expect(target).toHaveText('85%')
  await page.clock.fastForward('03:00')
  await expect(target).toHaveText('Stale')

  house.offline = false
  await expect(page.getByText('Live', { exact: true })).toBeVisible()
  await expect(target).toHaveText('85%')
})
