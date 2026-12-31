import { resolve } from 'node:path'

import { expect, test } from '@playwright/test'
import { createServer, type ViteDevServer } from 'vite'

import { fixture } from './predictionFixture'

let server: ViteDevServer
let url: string

test.beforeAll(async () => {
  server = await createServer({
    cacheDir: 'node_modules/.vite-predictions',
    resolve: {
      alias: {
        './db': resolve('tests/fixtures.ts'),
        '../server/predictions/page': resolve('tests/predictionFixture.ts'),
      },
    },
    server: { host: '127.0.0.1', port: 0, watch: null },
  })
  await server.listen()
  url = new URL('/wattsup/predictions', server.resolvedUrls!.local[0]).href
})

test.afterAll(() => server.close())

test('read-only page and data are public with and without Funnel', async ({ request }) => {
  for (const headers of [undefined, { 'Tailscale-Funnel-Request': '?1' }]) {
    const document = await request.get(url, { headers })
    expect(document.status()).toBe(200)
    expect(document.headers()['cache-control']).toContain('no-store')
    const html = await document.text()
    expect(html).toContain('WattsUp / Predictions')
    expect(html).not.toMatch(
      /<form|latitude|longitude|turbidity|coefficients|training|provenance/i,
    )

    const data = await request.get(url + '/data', { headers })
    expect(data.status()).toBe(200)
    expect(data.headers()['cache-control']).toContain('no-store')
    expect(await data.json()).toEqual(fixture)
  }
})

test('the public dashboard has no predictions link or editor', async ({ page }) => {
  await page.route('https://embed.windy.com/**', (map) => map.abort())
  await page.setExtraHTTPHeaders({ 'Tailscale-Funnel-Request': '?1' })
  await page.goto(new URL('/wattsup', url).href)
  await expect(page.getByText('18.4', { exact: true })).toBeVisible()
  await expect(page.locator('a[href*="predictions"]')).toHaveCount(0)
  await expect(page.getByText('Predictions', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Edit overnight target/ })).toHaveCount(0)
})

for (const phone of [false, true]) {
  test.describe(phone ? 'phone' : 'desktop', () => {
    test.use({
      hasTouch: phone,
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    })

    test('direct loads, forecasts and history details', async ({ page }) => {
      await page.goto(url)
      await expect(page.getByRole('heading', { name: /WattsUp.*Predictions/ })).toBeVisible()
      await page.reload({ waitUntil: 'networkidle' })
      await expect(page.locator('form, input, textarea, select')).toHaveCount(0)
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
      const chart = page.getByRole('region', { name: 'Battery forecast' })
      await expect(button(/^IFS/)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText('Set to 86%')).toBeVisible()
      await expect(chart).toContainText('140 kWh')
      await expect(chart.getByRole('img', { name: /Projected battery/ })).toHaveAccessibleName(
        /78% at 7 AM/,
      )
      await button(/^HRRR/).click()
      await expect(chart).toContainText('157 kWh')
      await expect(chart.getByRole('img', { name: /Projected battery/ })).toHaveAccessibleName(
        /72% at 7 AM/,
      )
      await button('Next night').click()
      await expect(page.getByText('Tentative target')).toBeVisible()
      await expect(chart.getByRole('status')).toContainText('HRRR')
      await button(/^IFS/).click()
      await expect(chart).toContainText('152 kWh')
      await button('Next night').click()
      await expect(button('Next night')).toBeDisabled()
      await button('Previous night').click()
      await button('Previous night').click()

      const solar = page.getByRole('region', { name: 'Solar generation' })
      await expect(solar.getByRole('button')).toHaveCount(7)
      await expect(solar).toContainText('10.0 kWh')
      const detail = page.locator('footer')
      await expect(solar).toContainText('6/7')
      const incomplete = button(
        /Dec 27.*Solar generation.*Forecast 127 kWh.*Measured unavailable/,
      )
      await incomplete.click()
      await expect(detail).toContainText('127 / — kWh')
      await expect(detail).toContainText('Incomplete telemetry')
      await button('Close details').click()
      await button(/Dec 26.*Solar generation.*interpolated energy/).click()
      await expect(detail).toContainText('Includes interpolated energy')
      await button('Close details').click()
      const last = solar.getByRole('button').last()
      if (phone) {
        await last.tap()
      } else {
        await last.hover()
        await expect(detail).toContainText('Dec 29')
        await last.press('ArrowLeft')
        await expect(detail).toContainText('Dec 28')
        await page.keyboard.press('ArrowRight')
      }
      await expect(detail).toContainText('129 / 139 kWh')
      await button('30 days').click()
      await expect(solar.getByRole('button')).toHaveCount(30)
      await button('Battery').click()
      await expect(page.getByText(/Avg gap 2.0 pts/)).toBeVisible()
      await button('7 days').click()
      await expect(
        button(/Dec 29.*Overnight target.*Suggested 77%.*Recorded or estimated target 75%/),
      ).toBeVisible()
      const minimum = page.getByRole('region', { name: 'Minimum charge' })
      await expect(minimum).toContainText('Avg error 7.7 pts')
      await expect(minimum).toContainText('6/7')
      await button(/Dec 27.*Overnight target.*Recorded or estimated target unavailable/).click()
      await expect(detail).toContainText('36 / 33%')
      await expect(detail).toContainText('observed low only')
      await button('Energy').click()
      await button(/^RRFS/).click()
      await expect(solar).toContainText('No paired days')
      await expect(
        button(/Dec 29.*Solar generation.*Forecast unavailable.*Measured 139 kWh/),
      ).toBeVisible()
      await expect(chart).toContainText('132 kWh')
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(page.viewportSize()!.width)
    })
  })
}

test('a forecast can stand alone while days without either side stay empty', async ({
  page,
}) => {
  await page.clock.install()
  const history = fixture.history.map(({ date, forecasts }) => ({
    date,
    forecasts,
    measured: null,
  }))
  await page.route('**/predictions/data', (route) =>
    route.fulfill({ json: { ...fixture, history } }),
  )
  await page.goto(url, { waitUntil: 'networkidle' })
  await page.clock.fastForward(61_000)
  const solar = page.getByRole('region', { name: 'Solar generation' })
  await expect(solar).toContainText('No paired days')
  await expect(
    solar.getByRole('button', { name: /Dec 29.*Forecast 129 kWh.*Measured unavailable/ }),
  ).toBeVisible()
  await page.getByRole('button', { name: /^RRFS/ }).click()
  await expect(page.getByText('No completed forecasts yet')).toBeVisible()
})
