import { expect, type Page } from '@playwright/test'

import { test } from './browser.ts'

async function traceRuns(page: Page) {
  // Every new SVG move starts a disconnected section of the visible line.
  const lines = page.locator('g > svg > path[fill="none"][stroke-linecap="round"]')
  await expect(lines).toHaveCount(5)

  return lines.evaluateAll((paths) =>
    paths.map((path) => path.getAttribute('d')?.match(/M/g)?.length),
  )
}

test('individual traces bridge almost an entire month of missing values', async ({
  page,
  feed,
}) => {
  feed.show('sparse')
  await page.goto('/wattsup?range=30d')
  expect(await traceRuns(page)).toEqual([1, 1, 1, 1, 1])

  await page.getByRole('slider', { name: 'Solar and home history' }).hover()

  const tooltip = page.getByRole('tooltip')
  await expect(tooltip.getByText('≈', { exact: true })).toHaveCount(2)
  await expect(tooltip).toContainText('≈ 18.40 kW')
  await expect(tooltip).toContainText('≈ 10.00 kW charging')
  await expect(tooltip.getByText('0.00 kW idle', { exact: true })).toBeVisible()
  await expect(page.locator('[data-crosshair] span')).toHaveCount(5)
})

test('a site-wide interruption leaves every trace and the tooltip empty', async ({
  page,
  feed,
}) => {
  feed.show('interrupted')
  await page.goto('/wattsup')
  expect(await traceRuns(page)).toEqual([2, 2, 2, 2, 2])

  await page.getByRole('slider', { name: 'Battery and grid history' }).hover()

  const tooltip = page.getByRole('tooltip')
  await expect(tooltip.getByLabel('No reading')).toHaveCount(5)
  await expect(tooltip).not.toContainText('bucket')
  await expect(page.locator('[data-crosshair] span')).toHaveCount(0)
})

test('the SOC marker follows a softened step while the tooltip retains the measured percent', async ({
  page,
  feed,
}) => {
  feed.show('whole-percent')
  await page.goto('/wattsup')

  // The center is one minute before the meter changes from 77% to 78%.
  const level = page.getByRole('slider', { name: 'Battery level history' })
  await level.hover()
  const tooltip = page.getByRole('tooltip')
  await expect(tooltip.getByText('77%', { exact: true })).toBeVisible()
  await expect(tooltip).not.toContainText('bucket')

  const bounds = (await level.boundingBox())!
  const dot = (await level.locator('[data-crosshair] span').boundingBox())!
  const position = (dot.y + dot.height / 2 - bounds.y) / bounds.height
  expect(position).toBeGreaterThan(0.1)
  expect(position).toBeLessThan(0.9)
})
