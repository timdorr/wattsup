import { expect, type Page } from '@playwright/test'

import { test } from './browser.ts'

async function checkTimeAxes(page: Page) {
  const axes = page.locator('[data-time-axis]')
  await expect(axes).toHaveCount(3)

  const [first, second, third] = await axes.evaluateAll((rows) =>
    rows.map((row) =>
      Array.from(row.children).flatMap((tick) => {
        // Tick containers can be zero-width anchors. Measure the labels themselves.
        const range = document.createRange()
        range.selectNodeContents(tick)
        const { left, right, width } = range.getBoundingClientRect()
        return width ? [{ label: tick.textContent, left, right }] : []
      }),
    ),
  )

  expect(second).toEqual(first)
  expect(third).toEqual(first)
  expect(first.length).toBeGreaterThanOrEqual(2)
  for (let i = 1; i < first.length; i++) {
    expect(first[i].left).toBeGreaterThan(first[i - 1].right)
  }

  const plots = await page.getByRole('slider').evaluateAll((rows) =>
    rows.map((row) => {
      const { left, right } = row.getBoundingClientRect()
      return { left, right }
    }),
  )
  expect(plots).toHaveLength(3)
  expect(plots[1]).toEqual(plots[0])
  expect(plots[2]).toEqual(plots[0])
}

const cases = {
  normal: ['12:30:00 PM', '18.4', '6.2', '10.0', 'Charging', '2.2', 'Exporting', '78%'],
  dip: ['11:42:00 AM', '2.7', '10.0', '4.0', 'Discharging', '3.3', 'Importing', '73%'],
  charge: ['36.0', '20.3', 'Charging', '10.1', 'Exporting', '46%'],
  discharge: ['29.8', '19.2', 'Discharging', '6.9', 'Importing', '16%'],
  holding: ['Holding steady'],
  full: ['Fully charged', '100%'],
  reserve: ['At reserve', '20%'],
  outage: [
    '12:45:00 PM',
    'Grid outage',
    '12:36 PM',
    '9 min',
    '3.4',
    '7.6',
    '4.2',
    'Down',
    '0 W detected',
    '79%',
  ],
  failure: [
    '12:32:00 PM',
    'Data unavailable',
    '12:30 PM',
    '2 min ago',
    'Unknown',
    '18.4',
    '18,400 W',
    '6,200 W',
    '10,000 W',
    '2,200 W',
    'Exporting',
  ],
}

for (const [scenario, expected] of Object.entries(cases)) {
  for (const width of [1280, 1920]) {
    test(`${scenario} at ${width}`, async ({ page, feed }, testInfo) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text())
      })

      await page.setViewportSize({ width, height: (width * 9) / 16 })
      feed.show(scenario)
      await page.goto('/')
      await page.evaluate(() => document.fonts.ready)
      await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(0, 0, 0)')

      const dashboard = page.locator('main')
      for (const label of expected) await expect(dashboard).toContainText(label)

      await expect(dashboard).not.toContainText(/\dh average/)
      const alert = page
        .getByRole('alert')
        .or(page.getByRole('status'))
        .filter({ hasText: /Grid outage|Data unavailable/ })
      if (scenario === 'outage' || scenario === 'failure') {
        await expect(alert).toContainText(
          scenario === 'outage' ? 'Grid outage' : 'Data unavailable',
        )
        const solar = page.getByRole('heading', { name: 'Solar' })
        expect((await alert.boundingBox())!.y).toBeLessThan((await solar.boundingBox())!.y)
      } else {
        await expect(alert).toHaveCount(0)
      }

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
      await checkTimeAxes(page)
      expect(errors).toEqual([])
      await page.screenshot({ path: testInfo.outputPath(`${scenario}-${width}.png`) })
    })
  }
}

const layouts = [
  { width: 1280, height: 720, range: '5m', scenario: 'dip' },
  { width: 1920, height: 1080, range: '15m', scenario: 'mixed' },
  { width: 360, height: 800, range: '5m', scenario: 'normal' },
  { width: 390, height: 844, range: '30m', scenario: 'mixed' },
  { width: 1440, height: 900, range: '7d', scenario: 'normal' },
  { width: 1024, height: 768, range: '12h', scenario: 'dip' },
  { width: 430, height: 932, range: '24h', scenario: 'outage' },
  { width: 390, height: 844, range: '1h', scenario: 'normal' },
  { width: 360, height: 800, range: '30d', scenario: 'failure' },
  { width: 844, height: 390, range: '2d', scenario: 'dip' },
  { width: 3840, height: 2160, range: '14d', scenario: 'normal' },
]

for (const { width, height, range, scenario } of layouts) {
  test(`responsive ${width}x${height} at ${range}`, async ({ newPage, feed }, testInfo) => {
    const mobile = width < 960
    const page = await newPage({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
    })

    feed.show(scenario)
    await page.goto(`/wattsup?range=${range}`)
    await page.evaluate(() => document.fonts.ready)
    const select = page.getByRole('combobox', { name: 'History range' })
    await expect(select).toHaveValue(range)
    await expect(page.getByText('Grid export')).toBeVisible()
    if (mobile) expect((await select.boundingBox())!.height).toBeGreaterThanOrEqual(44)

    const dimensions = await page.evaluate(() => ({
      width: document.body.scrollWidth,
      height: document.body.scrollHeight,
    }))
    expect(dimensions.width).toBeLessThanOrEqual(width + 1)
    if (!mobile) expect(dimensions.height).toBeLessThanOrEqual(height + 1)
    await checkTimeAxes(page)

    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath(`${scenario}-${width}-${range}.png`),
    })

    if (mobile) {
      const map = (await page.locator('iframe').boundingBox())!
      expect(map.width).toBeGreaterThan(width * 0.8)
      expect(map.height).toBeGreaterThanOrEqual(250)
      expect(map.height).toBeLessThanOrEqual(350)

      await page.getByText('Grid export').scrollIntoViewIfNeeded()
      await expect(page.getByText('Grid export')).toBeInViewport()
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0)
    }
    await page.close()
  })
}

test('a new EventSource gets a complete hour on every connection', async ({ page }) => {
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
  expect(lengths).toEqual([720, 720])
})

for (const prefix of ['', '/wattsup']) {
  test(`the favicon loads at ${prefix || '/'}`, async ({ page }) => {
    await page.goto(prefix || '/')
    const icon = page.locator('head link[rel="icon"]')
    await expect(icon).toHaveAttribute('href', /^\/wattsup\/assets\/favicon-.*\.ico$/)

    const size = await icon.evaluate(async (link: HTMLLinkElement) => {
      const image = new Image()
      image.src = link.href
      await image.decode()
      return [image.naturalWidth, image.naturalHeight]
    })
    expect(size).toEqual([64, 64])
  })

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
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.origin !== 'https://embed.windy.com') paths.push(url.pathname)
  })

  await page.goto('/wattsup')
  await page.evaluate(() => document.fonts.ready)
  await expect(page.getByText('Generating')).toBeVisible()

  expect(paths).toContain('/wattsup')
  expect(paths.some((path) => path.endsWith('.css'))).toBe(true)
  expect(
    paths.every(
      (path) =>
        path === '/wattsup' ||
        path === '/wattsup/events' ||
        path.startsWith('/wattsup/assets/'),
    ),
  ).toBe(true)

  const canonical = await request.get('/wattsup/?range=7d', { maxRedirects: 0 })
  expect(canonical.status()).toBe(308)
  expect(canonical.headers().location).toBe('/wattsup?range=7d')

  expect((await request.get('/tv')).status()).toBe(404)
  expect((await request.get('/wattsup/tv')).status()).toBe(404)
})
