import { expect, type Page } from '@playwright/test'

import { test } from './browser.ts'

function estimateButton(page: Page) {
  return page.getByRole('button').filter({ hasText: /to (full|20%)/ })
}

test('changing the average changes the estimate without changing instantaneous power', async ({
  page,
  feed,
}) => {
  feed.show('mixed')
  await page.goto('/wattsup')
  const estimate = estimateButton(page)
  await expect(estimate).toContainText('7:30 to full')
  await expect(estimate).not.toContainText('average')
  await expect(page.getByText('1h avg')).toBeVisible()

  await estimate.hover()
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip).toContainText('4.5 kW')
  await expect(tooltip).toContainText('33.8 kWh')
  await page.keyboard.press('Escape')
  await expect(tooltip).toBeHidden()

  await page.getByLabel('History range').selectOption('3h')
  await expect(estimate).toContainText('23:08 to 20%')
  await expect(page.getByText('3h avg')).toBeVisible()
  await expect(estimate).not.toContainText('average')
  await expect(page.getByText('Charging', { exact: true })).toBeVisible()
  await expect(estimate).not.toContainText('11p')

  await page.getByRole('slider', { name: 'Battery level history' }).press('ArrowLeft')
  await expect(estimate).toContainText('23:08 to 20%')
  feed.advance(1000)
  await expect(estimate).toContainText('23:08 to 20%')

  await page.goBack()
  await expect(estimate).toContainText('7:30 to full')
})

test('shorter ranges follow a recent switch to charging more quickly', async ({
  page,
  feed,
}) => {
  feed.show('mixed')
  // The estimate renders on the server before the selector is interactive.
  const connected = page.waitForResponse(/\/events\?range=1h$/)
  await page.goto('/wattsup')
  await connected

  const estimate = estimateButton(page)
  await expect(estimate).toHaveText('7:30 to full')

  for (const [key, time] of [
    ['30m', '3:55'],
    ['15m', '3:24'],
    ['5m', '3:23'],
  ]) {
    await page.getByLabel('History range').selectOption(key)
    await expect(estimate).toHaveText(`${time} to full`)
    await expect(page.getByText('10,000 W', { exact: true })).toBeVisible()
  }

  await estimate.hover()
  await expect(page.getByRole('tooltip')).toContainText('Weighted charge (5m)')
})

for (const [scene, label] of [
  ['normal', 'to full'],
  ['mixed', 'to 20%'],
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
  newPage,
  feed,
}) => {
  feed.show('mixed')
  const page = await newPage({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  })
  await page.goto('/wattsup?range=3h')
  await estimateButton(page).tap()
  const details = page.getByRole('tooltip')
  await expect(details).toContainText('Weighted discharge (3h)')
  await expect(details).toContainText('89.1 kWh')
  await expect(details).toContainText('3.9 kW')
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
    const trigger = estimateButton(page)
    await expect(trigger).toContainText('23:08 to 20%')
    await page.screenshot({ path: info.outputPath(`mixed-${width}.png`) })
    await trigger.hover()
    await expect(page.getByRole('tooltip')).toBeVisible()
    await page.screenshot({ path: info.outputPath(`estimate-details-${width}.png`) })

    // The projection details cover the graph visually, but must not trap the pointer.
    await page.getByRole('slider', { name: 'Battery level history' }).hover()
    await expect(page.locator('[data-crosshair]')).toHaveCount(3)
    await expect(page.getByText('Estimated time remaining')).toBeHidden()
    await expect(trigger).toContainText('23:08 to 20%')
  })
}

// Both fixtures are four hours from grid charging. Their projected reserves differ.
for (const [scene, summary, level, outcome, margin] of [
  ['evening', '7:09 to 20% · 42% at 11p (3:09 left)', '42%', 'Runtime at 11 PM', '3h 09m'],
  ['shortfall', '2:17 to 20% · 20% at 11p (1:43 short)', '20%', 'Shortfall at 11 PM', '1h 43m'],
]) {
  for (const [width, height] of [
    [1280, 720],
    [1920, 1080],
    [390, 844],
    [360, 800],
    [320, 760],
  ]) {
    test(`${scene} compared to grid charging at ${width}`, async ({ page, feed }, info) => {
      feed.show(scene)
      await page.setViewportSize({ width, height })
      await page.goto('/wattsup')
      await page.evaluate(() => document.fonts.ready)
      const estimate = estimateButton(page)
      await expect(estimate).toHaveText(summary)

      // All visible fragments should share a line and stay inside the battery column.
      const fits = await estimate.evaluate((button) => {
        const bounds = button.closest('section')!.getBoundingClientRect()
        const range = document.createRange()
        const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
        const center = button.getBoundingClientRect().top + button.clientHeight / 2

        while (text.nextNode()) {
          const node = text.currentNode
          if (!node.textContent?.trim()) continue

          range.selectNodeContents(node)
          for (const rect of Array.from(range.getClientRects())) {
            if (rect.top > center || rect.bottom < center) return false
            if (rect.left < bounds.left || rect.right > bounds.right + 1) return false
          }
        }
        return true
      })
      expect(fits).toBe(true)

      await page.screenshot({ fullPage: true, path: info.outputPath(`${scene}-${width}.png`) })
      const dimensions = await page.evaluate(() => [
        document.body.scrollWidth,
        document.body.scrollHeight,
      ])
      expect(dimensions[0]).toBeLessThanOrEqual(width)
      if (width >= 1280) expect(dimensions[1]).toBeLessThanOrEqual(height)

      await estimate.hover()
      const details = page.getByRole('tooltip')
      await expect(details).toContainText('Grid charging starts')
      await expect(details).toContainText('Projected battery level')
      await expect(details.getByText(level, { exact: true })).toBeVisible()
      await expect(details).toContainText(outcome)
      await expect(details).toContainText(margin)
    })
  }
}

test('the charge projected at the cutoff follows the selected weighted rate', async ({
  page,
  feed,
}) => {
  feed.show('evening')
  await page.goto('/wattsup')
  const estimate = estimateButton(page)
  await expect(estimate).toContainText('42% at 11p')

  await estimate.hover()
  await expect(page.getByRole('tooltip')).toContainText('42%')
  await page.getByLabel('History range').selectOption('5m')
  await expect(estimate).toContainText('43% at 11p')
  await expect(page.getByText('70%', { exact: true })).toBeVisible()
})

test('long charts keep their range but use the same six-hour estimate', async ({
  page,
  feed,
}) => {
  feed.show('evening')
  await page.goto('/wattsup?range=6h')
  const estimate = estimateButton(page)
  await estimate.hover()
  const details = page.getByRole('tooltip')
  await expect(details).toContainText('Weighted discharge (6h)')
  const sixHours = await estimate.innerText()

  for (const key of ['12h', '24h', '2d', '7d', '14d', '30d']) {
    await page.mouse.move(0, 0)
    await page.getByLabel('History range').selectOption(key)
    await expect(page).toHaveURL((url) => url.searchParams.get('range') === key)
    await expect(page.getByLabel('History range')).toHaveValue(key)
    await estimate.hover()
    await expect(details).toContainText('Weighted discharge (6h)')
    expect(await estimate.innerText()).toBe(sixHours)
  }
})
