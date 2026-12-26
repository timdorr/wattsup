import { expect } from '@playwright/test'

import { test } from './browser.ts'

test('a silent stream expires locally and wake replaces history and live readings', async ({
  page,
  feed,
}) => {
  feed.show('dip')
  await page.clock.install({ time: feed.snapshot().now })
  const connected = page.waitForResponse((response) =>
    response.url().endsWith('/wattsup/events?range=1h'),
  )
  await page.goto('/wattsup')
  await connected
  await expect(page.getByText('Importing')).toBeVisible()
  const map = page.frameLocator('iframe').locator('body')
  await expect(map).toContainText('Satellite')
  await map.evaluate((node) => {
    node.dataset.zoom = 'changed'
  })

  await page.clock.fastForward(61_000)
  await expect(page.getByText('Reconnecting')).toBeVisible()
  await expect(page.getByText(/to (full|20%)/)).toHaveCount(0)
  await expect(page.getByText('N/A')).toHaveCount(3)
  await expect(page.getByText('Last import 3.3 kW')).toBeVisible()

  feed.show('normal')
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await expect(page.getByText('Exporting')).toBeVisible()
  await expect(page.getByText('Live')).toBeVisible()
  await expect(map).toHaveAttribute('data-zoom', 'changed')

  const power = page.getByRole('region', { name: 'Power history' })
  await expect(power.getByText('12:30', { exact: true })).toHaveCount(2)
})
