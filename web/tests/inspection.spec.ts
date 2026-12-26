import { expect, type Page } from '@playwright/test'

import { test } from './browser.ts'

function solarPlot(page: Page) {
  return page.getByRole('slider', { name: 'Solar and home history' })
}

async function visibleTooltip(page: Page) {
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip).toBeVisible()
  const box = (await tooltip.boundingBox())!
  const viewport = page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
  return tooltip
}

test('inspect one measured timestamp across charts and keep live data moving', async ({
  page,
  feed,
}, info) => {
  const calls: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/observation?')) calls.push(request.url())
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/wattsup')
  await page.evaluate(() => document.fonts.ready)

  const plot = solarPlot(page)
  const box = (await plot.boundingBox())!
  const lookup = page.waitForResponse((r) => r.url().includes('/wattsup/observation?'))
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.6)
  const reading = await (await lookup).json()
  expect(reading.solar).toBeLessThan(3000)
  expect(reading.grid).toBeGreaterThan(3000)
  const crosshairs = page.locator('[data-crosshair]')
  await expect(crosshairs).toHaveCount(3)
  const positions = await crosshairs.evaluateAll((lines) =>
    lines.map((line) => line.getBoundingClientRect().x),
  )
  expect(new Set(positions).size).toBe(1)
  const tooltip = await visibleTooltip(page)
  await expect(tooltip).toContainText((reading.solar / 1000).toFixed(2) + ' kW')
  await expect(tooltip).toContainText((reading.grid / 1000).toFixed(2) + ' kW importing')
  await expect(tooltip).not.toContainText('bucket')
  const inspected = await tooltip.innerText()

  await page.screenshot({ path: info.outputPath('inspection-1440.png') })
  feed.advance(2000)
  await expect(page.getByText('18.6', { exact: true })).toBeVisible()
  expect(await tooltip.innerText()).toBe(inspected)

  await page.mouse.move(box.x + box.width - 2, box.y + 20, { steps: 18 })
  await expect.poll(() => calls.length).toBe(2)
  await visibleTooltip(page)
  const edge = (await tooltip.boundingBox())!
  const selectedX = box.x + box.width - 2
  expect(edge.x > selectedX || edge.x + edge.width < selectedX).toBe(true)
  await page.mouse.move(5, 5)
  await expect(tooltip).toBeHidden()
})

for (const minutes of [5, 15, 30]) {
  const range = `${minutes}m`

  test(`the ${range} charts share a window and inspect measured readings`, async ({ page }) => {
    await page.goto(`/wattsup?range=${range}`)
    const plots = page.getByRole('slider')
    await expect(plots).toHaveCount(3)

    const spans = await plots.evaluateAll((charts) =>
      charts.map(
        (chart) =>
          Number(chart.getAttribute('aria-valuemax')) -
          Number(chart.getAttribute('aria-valuemin')),
      ),
    )
    expect(spans).toEqual(Array(3).fill(minutes * 60_000))

    const lookup = page.waitForResponse((response) =>
      response.url().includes('/wattsup/observation?'),
    )
    await solarPlot(page).hover()
    const response = await lookup
    expect(new URL(response.url()).searchParams.get('range')).toBe(range)
    expect(response.ok()).toBe(true)

    const reading = await response.json()
    const tooltip = await visibleTooltip(page)
    await expect(tooltip).not.toContainText('bucket')
    await expect(tooltip).toContainText((reading.solar / 1000).toFixed(2) + ' kW')
    await expect(page.locator('[data-crosshair]')).toHaveCount(3)
  })
}

test('keyboard inspection on a multi-day chart uses labeled local buckets', async ({
  page,
}) => {
  let requests = 0
  page.on('request', (r) => {
    if (r.url().includes('/observation?')) requests++
  })
  await page.goto('/wattsup?range=7d')
  const level = page.getByRole('slider', { name: 'Battery level history' })
  await level.focus()
  await page.keyboard.press('ArrowLeft')
  const tooltip = await visibleTooltip(page)
  await expect(tooltip).toContainText('bucket')
  const selected = await level.getAttribute('aria-valuenow')
  await page.keyboard.press('ArrowLeft')
  await expect(level).not.toHaveAttribute('aria-valuenow', selected!)

  await page.keyboard.press('ArrowRight')
  await expect(level).toHaveAttribute('aria-valuenow', selected!)
  await page.keyboard.press('Escape')
  await expect(tooltip).toBeHidden()
  expect(requests).toBe(0)
})

test('touch drag persists after release, supports scrolling and dismisses outside', async ({
  newPage,
}, info) => {
  const page = await newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  await page.goto('/wattsup?range=3h')
  await page.evaluate(() => document.fonts.ready)
  const plot = solarPlot(page)
  const box = (await plot.boundingBox())!
  const y = box.y + 60
  await page.touchscreen.tap(box.x + 12, y)
  const tooltip = await visibleTooltip(page)
  const session = await page.context().newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    })
  const initial = await tooltip.innerText()

  await touch('touchStart', box.x + 12, y)
  await touch('touchMove', box.x + box.width * 0.73, y)
  await touch('touchEnd', 0, 0)
  await expect(tooltip).not.toHaveText(initial)
  await expect(tooltip).not.toContainText('bucket')
  await visibleTooltip(page)
  await page.screenshot({ path: info.outputPath('inspection-390.png') })

  await page.touchscreen.tap(38, 25)
  await expect(tooltip).toBeHidden()
  await touch('touchStart', 100, y)
  await touch('touchMove', 100, y - 150)
  await touch('touchEnd', 0, 0)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0)
  await page.close()
})

test('lookup accepts only short ranges and a measurement timestamp', async ({ request }) => {
  expect((await request.get('/observation?range=30d&at=123')).status()).toBe(400)
  expect((await request.get('/observation?range=3h&at=bad')).status()).toBe(400)
  expect((await request.post('/wattsup/observation')).status()).toBe(405)
})

test('a missing observation shows estimates from the displayed traces', async ({ page }) => {
  await page.route('**/observation?*', (route) =>
    route.fulfill({ body: 'null', contentType: 'application/json' }),
  )
  await page.goto('/wattsup')
  await solarPlot(page).hover()
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip.getByText('≈', { exact: true })).toHaveCount(5)
  await expect(page.locator('[data-crosshair] span')).toHaveCount(5)
  await expect(solarPlot(page)).toHaveAttribute('aria-valuetext', /approximately/)
  await page.getByLabel('History range').selectOption('7d')
  await expect(page).toHaveURL(/range=7d/)
  await expect(tooltip).toHaveCount(0)
})

test('missing fields use the graph without replacing measured zeroes', async ({ page }) => {
  await page.route('**/observation?*', (route) => {
    const at = Number(new URL(route.request().url()).searchParams.get('at'))
    return route.fulfill({
      json: { at, solar: null, home: null, battery: 0, grid: null, soc: 70 },
    })
  })

  await page.goto('/wattsup')
  await solarPlot(page).hover()

  const tooltip = page.getByRole('tooltip')
  await expect(tooltip.getByText('≈', { exact: true })).toHaveCount(3)
  await expect(tooltip.getByText('0.00 kW idle', { exact: true })).toBeVisible()
  await expect(tooltip.getByText('70%', { exact: true })).toBeVisible()
})
