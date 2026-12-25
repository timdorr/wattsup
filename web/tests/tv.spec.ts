import { test, expect } from '@playwright/test'

const cases = {
  normal: ['12:30:00 PM', '18.4', '6.2', '10.0', 'Charging', '2.2', 'Exporting', '78%'],
  dip: ['11:42:00 AM', '2.7', '10.0', '4.0', 'Discharging', '3.3', 'Importing', '73%'],
  outage: [
    '12:45:00 PM',
    'Grid outage',
    '12:36 PM',
    '9 min',
    '3.4',
    '7.6',
    '4.2',
    'Down',
    'On backup',
    '79%',
  ],
  failure: [
    '12:32:00 PM',
    'Data unavailable',
    '12:30 PM',
    '2 min ago',
    'Unknown',
    'Last 18.4 kW',
  ],
}

for (const [scenario, expected] of Object.entries(cases)) {
  for (const width of [1280, 1920]) {
    test(`${scenario} at ${width}`, async ({ page }, testInfo) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text())
      })

      await page.setViewportSize({ width, height: (width * 9) / 16 })
      await page.goto('/?scenario=' + scenario)
      await page.evaluate(() => document.fonts.ready)
      const dashboard = page.locator('main')
      for (const label of ['Demo', ...expected]) await expect(dashboard).toContainText(label)

      const fits = await dashboard.evaluate((el) => {
        const { right, bottom } = el.getBoundingClientRect()
        return (
          right <= window.innerWidth + 1 &&
          bottom <= window.innerHeight + 1 &&
          document.body.scrollHeight <= window.innerHeight + 1 &&
          document.body.scrollWidth <= window.innerWidth + 1
        )
      })

      expect(fits).toBe(true)
      expect(errors).toEqual([])
      await page.screenshot({ path: testInfo.outputPath(`${scenario}-${width}.png`) })
    })
  }
}

test('phone preview and 4K', async ({ browser }) => {
  for (const [width, height] of [
    [390, 844],
    [3840, 2160],
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: width === 390 })
    await page.goto('/?scenario=outage')
    await page.evaluate(() => document.fonts.ready)
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(width + 1)
    await expect(page.getByText('Grid outage')).toBeVisible()
    await expect(page.getByText('Grid export')).toBeVisible()
    await page.close()
  }
})

test('a new EventSource gets a complete three hours on every connection', async ({ page }) => {
  await page.goto('/')
  const lengths = await page.evaluate(async () => {
    function read() {
      return new Promise<number>((resolve, reject) => {
        const stream = new EventSource('/events')
        stream.onmessage = ({ data }) => {
          stream.close()
          resolve(JSON.parse(data).history.length)
        }
        stream.onerror = () => reject(new Error('Stream unavailable'))
      })
    }
    return [await read(), await read()]
  })
  expect(lengths).toEqual([540, 540])
})

for (const prefix of ['', '/wattsup']) {
  test(`GET ${prefix}/api/v1/status accepts a plain request and rejects writes`, async ({
    request,
  }) => {
    const path = prefix + '/api/v1/status'
    const response = await request.get(path)
    expect(response.status()).toBe(200)
    expect(response.headers()['cache-control']).toBe('no-store')
    expect(await response.json()).toMatchObject({ status: 'live', solar_w: 18400 })

    expect((await request.post(path)).status()).toBe(405)
    expect((await request.delete(prefix + '/events')).status()).toBe(405)
  })
}

test('nginx mount owns its assets and serves the dashboard directly', async ({
  page,
  request,
}) => {
  const paths: string[] = []
  page.on('request', (request) => paths.push(new URL(request.url()).pathname))

  await page.goto('/wattsup')
  await page.evaluate(() => document.fonts.ready)
  await expect(page.getByText('Generating')).toBeVisible()

  expect(paths).toContain('/wattsup')
  expect(paths.some((path) => path.endsWith('.css'))).toBe(true)
  expect(
    paths.every((path) => path === '/wattsup' || path.startsWith('/wattsup/assets/')),
  ).toBe(true)

  const canonical = await request.get('/wattsup/?scenario=dip', { maxRedirects: 0 })
  expect(canonical.status()).toBe(308)
  expect(canonical.headers().location).toBe('/wattsup?scenario=dip')

  expect((await request.get('/tv')).status()).toBe(404)
  expect((await request.get('/wattsup/tv')).status()).toBe(404)
})
