import { expect } from '@playwright/test'

import { test } from './browser.ts'

test('the dashboard embeds one sandboxed Windy satellite view', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto('/wattsup')

  const map = page.locator('iframe')
  await expect(map).toHaveCount(1)
  await expect(map).toHaveAttribute('title', /Windy/i)
  await expect(map).toHaveAttribute('src', /^https:\/\/embed\.windy\.com\//)
  const url = new URL((await map.getAttribute('src'))!)
  expect(url.origin + url.pathname).toBe('https://embed.windy.com/embed.html')
  expect(Object.fromEntries(url.searchParams)).toEqual({
    type: 'map',
    location: 'coordinates',
    metricRain: 'default',
    metricTemp: 'default',
    metricWind: 'default',
    zoom: '9',
    overlay: 'satellite',
    level: 'surface',
    lat: '38.7',
    lon: '-9.1',
  })

  const permissions = (await map.getAttribute('sandbox'))!.split(/\s+/)
  expect(new Set(permissions)).toEqual(
    new Set([
      'allow-same-origin',
      'allow-scripts',
      'allow-popups',
      'allow-popups-to-escape-sandbox',
    ]),
  )

  const bounds = (await map.boundingBox())!
  expect(Math.abs(bounds.width - 608)).toBeLessThan(32)
  expect(Math.abs(bounds.height - 382)).toBeLessThan(32)
  const today = (await page.getByRole('heading', { name: 'Today' }).boundingBox())!
  const brand = (await page.getByRole('heading', { name: 'WattsUp' }).boundingBox())!
  expect(today.y).toBeGreaterThan(bounds.y + bounds.height)
  expect(brand.y).toBeGreaterThan(today.y)
})

test('map state survives live readings, inspection, new ranges and alert recovery', async ({
  page,
  feed,
}) => {
  const connected = page.waitForResponse(/\/events\?range=1h$/)
  await page.goto('/')
  await connected

  // Mark the document inside the frame. A reload would lose this even if
  // the iframe element itself stayed mounted.
  const body = page.frameLocator('iframe').locator('body')
  await expect(body).toContainText('Satellite')
  await body.evaluate((node) => {
    node.dataset.pan = 'saved'
  })

  feed.advance(2000)
  await expect(page.getByText('18.6', { exact: true })).toBeVisible()
  await page.getByRole('slider', { name: 'Solar and home history' }).hover()
  await expect(page.locator('[data-crosshair]')).toHaveCount(3)

  const nextStream = page.waitForResponse(/\/events\?range=3h$/)
  await page.getByLabel('History range').selectOption('3h')
  await nextStream
  await expect(page).toHaveURL(/range=3h/)

  feed.show('outage')
  feed.advance(1000)
  await expect(page.getByText('Grid outage')).toBeVisible()
  feed.show('evening')
  feed.advance(1000)
  await expect(page.getByText('Grid outage')).toBeHidden()
  await expect(page.getByText('Online')).toBeVisible()
  await expect(body).toHaveAttribute('data-pan', 'saved')
})

test('a blocked weather provider leaves telemetry and charts live', async ({ page, feed }) => {
  await page.route('https://embed.windy.com/**', (route) => route.abort())
  const connected = page.waitForResponse(/\/events\?range=1h$/)
  const blocked = page.waitForEvent('requestfailed', (r) =>
    r.url().startsWith('https://embed.windy.com/'),
  )
  await page.goto('/wattsup')
  await Promise.all([connected, blocked])

  feed.advance(1000)
  await expect(page.getByText('18.5', { exact: true })).toBeVisible()
  await expect(page.getByText('Live', { exact: true })).toBeVisible()
  await expect(page.getByText('Data unavailable')).toBeHidden()
  await page.getByLabel('History range').selectOption('7d')
  await expect(page).toHaveURL(/range=7d/)
  await page.getByRole('slider', { name: 'Battery level history' }).press('ArrowLeft')
  await expect(page.locator('[data-crosshair]')).toHaveCount(3)
})

test('without a map, battery level and totals share the right column', async ({
  page,
  feed,
}, info) => {
  feed.weatherUrl = undefined
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/wattsup')
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('iframe')).toHaveCount(0)

  const level = (await page
    .getByRole('slider', { name: 'Battery level history' })
    .boundingBox())!
  const solar = (await page
    .getByRole('slider', { name: 'Solar and home history' })
    .boundingBox())!
  const today = (await page.getByRole('heading', { name: 'Today' }).boundingBox())!
  expect(level.x).toBeGreaterThan(solar.x + solar.width)
  expect(today.x).toBeGreaterThan(solar.x + solar.width)
  expect(today.y).toBeGreaterThan(level.y)
  expect(await page.evaluate(() => document.body.scrollHeight)).toBeLessThanOrEqual(721)

  await page.screenshot({ path: info.outputPath('without-weather-1280.png') })

  await page.setViewportSize({ width: 844, height: 390 })
  const times = await page.locator('[data-time-axis]').allInnerTexts()
  expect(times).toEqual([times[0], times[0], times[0]])
})

test('a swipe over the map scrolls the page until a tap enables Windy', async ({ newPage }) => {
  const page = await newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  await page.goto('/')
  const guard = page.getByRole('button', { name: 'Tap to use map' })
  await guard.scrollIntoViewIfNeeded()

  const session = await page.context().newCDPSession(page)
  const initial = await page.evaluate(() => scrollY)
  const bounds = (await guard.boundingBox())!
  const swipe = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: 180, y }],
    })

  await swipe('touchStart', bounds.y + 40)
  await swipe('touchMove', bounds.y + 190)
  await swipe('touchEnd', 0)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(initial)

  await guard.tap()
  await expect(guard).toBeHidden()
  await page.frameLocator('iframe').getByText('Satellite').tap()
  await expect(guard).toBeHidden()

  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(guard).toBeVisible()
  await page.close()
})

test('an explicit frame policy failure offers a link without a telemetry alert', async ({
  page,
}) => {
  await page.route('**/wattsup', async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      headers: { ...response.headers(), 'content-security-policy': "frame-src 'none'" },
    })
  })
  await page.goto('/wattsup')

  await expect(page.getByRole('link', { name: 'Open satellite map on Windy' })).toHaveAttribute(
    'href',
    /^https:\/\/embed\.windy\.com\//,
  )
  await expect(page.getByText('Live', { exact: true })).toBeVisible()
})
