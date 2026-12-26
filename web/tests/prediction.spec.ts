import { expect } from '@playwright/test'

import { test } from './browser.ts'

test('changing the average changes the estimate without changing instantaneous power', async ({
  page,
  feed,
}) => {
  feed.show('mixed')
  await page.goto('/wattsup')
  const estimate = page.getByRole('button', { name: /until/ })
  await expect(estimate).toContainText('3h 23m until full')
  await expect(estimate).toContainText('1h average')
  await estimate.hover()
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip).toContainText('10.0 kW')
  await expect(tooltip).toContainText('33.8 kWh')
  await page.keyboard.press('Escape')
  await expect(tooltip).toBeHidden()

  await page.getByLabel('History range').selectOption('3h')
  await expect(estimate).toContainText('14h 51m until 20%')
  await expect(estimate).toContainText('3h average')
  await expect(page.getByText('Charging', { exact: true })).toBeVisible()
  await expect(estimate).not.toContainText('11 PM')

  await page.getByRole('slider', { name: 'Battery level history' }).press('ArrowLeft')
  await expect(estimate).toContainText('14h 51m until 20%')
  feed.advance(1000)
  await expect(estimate).toContainText('3h average')

  await page.goBack()
  await expect(estimate).toContainText('3h 23m until full')
})

for (const [scene, label] of [
  ['normal', 'until full'],
  ['mixed', 'until 20%'],
  ['holding', 'Holding steady'],
  ['full', 'Fully charged'],
  ['reserve', 'At reserve'],
]) {
  test(`phone estimate for ${scene}`, async ({ feed, page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 })
    feed.show(scene)
    await page.goto(scene === 'mixed' ? '/wattsup?range=3h' : '/wattsup')
    await page.evaluate(() => document.fonts.ready)
    await expect(page.getByText(label, { exact: false })).toBeVisible()
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390)
    await page.screenshot({ fullPage: true, path: info.outputPath(`battery-${scene}-390.png`) })
  })
}

test('touch opens the projection details and tapping outside closes them', async ({
  browser,
  baseURL,
  feed,
}) => {
  feed.show('mixed')
  const page = await browser.newPage({
    baseURL,
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  })
  await page.goto('/wattsup?range=3h')
  await page.getByRole('button', { name: /until/ }).tap()
  const details = page.getByRole('tooltip')
  await expect(details).toContainText('89.1 kWh')
  await expect(details).toContainText('6.0 kW')
  await page.touchscreen.tap(50, 24)
  await expect(details).toBeHidden()
  await page.close()
})

for (const width of [1280, 1920]) {
  test(`discharge estimate at ${width} while currently charging`, async ({
    feed,
    page,
  }, info) => {
    feed.show('mixed')
    await page.setViewportSize({ width, height: (width * 9) / 16 })
    await page.goto('/wattsup?range=3h')
    await page.evaluate(() => document.fonts.ready)
    const trigger = page.getByRole('button', { name: /until/ })
    await expect(trigger).toContainText('14h 51m until 20%')
    await page.screenshot({ path: info.outputPath(`mixed-${width}.png`) })
    await trigger.hover()
    await expect(page.getByRole('tooltip')).toBeVisible()
    await page.screenshot({ path: info.outputPath(`estimate-details-${width}.png`) })

    // The projection details cover the graph visually, but must not trap the pointer.
    await page.getByRole('slider', { name: 'Battery level history' }).hover()
    await expect(page.locator('[data-crosshair]')).toHaveCount(3)
    await expect(page.getByText('Estimated time remaining')).toBeHidden()
    await expect(trigger).toContainText('14h 51m until 20%')
  })
}

for (const [scene, margin] of [
  ['evening', '3h 41m past 11 PM'],
  ['shortfall', '1h 33m short of 11 PM'],
]) {
  for (const [width, height] of [
    [1280, 720],
    [1920, 1080],
    [390, 844],
  ]) {
    test(`${scene} compared to grid charging at ${width}`, async ({ page, feed }, info) => {
      feed.show(scene)
      await page.setViewportSize({ width, height })
      await page.goto('/wattsup')
      await page.evaluate(() => document.fonts.ready)
      const estimate = page.getByRole('button', { name: /until/ })
      await expect(estimate).toContainText(margin)
      await page.screenshot({ fullPage: true, path: info.outputPath(`${scene}-${width}.png`) })
      const dimensions = await page.evaluate(() => [
        document.body.scrollWidth,
        document.body.scrollHeight,
      ])
      expect(dimensions[0]).toBeLessThanOrEqual(width)
      if (width >= 1280) expect(dimensions[1]).toBeLessThanOrEqual(height)

      await estimate.hover()
      await expect(page.getByRole('tooltip')).toContainText('Grid charging starts')
    })
  }
}

test('long charts keep their range but use the same six-hour estimate', async ({
  page,
  feed,
}) => {
  feed.show('evening')
  await page.goto('/wattsup?range=6h')
  const estimate = page.getByRole('button', { name: /until/ })
  await expect(estimate).toContainText('6h average')
  const sixHours = await estimate.innerText()

  for (const key of ['12h', '24h', '2d', '7d', '14d', '30d']) {
    await page.getByLabel('History range').selectOption(key)
    await expect(page).toHaveURL((url) => url.searchParams.get('range') === key)
    await expect(page.getByLabel('History range')).toHaveValue(key)
    await expect(estimate).toContainText('6h average')
    expect(await estimate.innerText()).toBe(sixHours)
  }
})
