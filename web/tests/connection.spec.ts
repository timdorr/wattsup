import { expect } from '@playwright/test'

import { test } from './browser.ts'

const wholeWatts = /^\d[\d,]* W$/

test('the four power readings expire before a silent feed becomes stale', async ({
  page,
  feed,
}) => {
  const now = feed.snapshot().now
  await page.clock.install({ time: now - 1000 })
  await page.clock.pauseAt(now)

  const connected = page.waitForResponse(/\/events\?range=1h$/)
  await page.goto('/wattsup')
  await connected

  const units = page.getByText('kW', { exact: true })
  const watts = page.getByText(wholeWatts)
  await expect(units).toHaveCount(4)
  await page.clock.runFor(4000)
  await expect(units).toHaveCount(4)
  await expect(watts).toHaveText(['18,400 W', '6,200 W', '10,000 W', '2,200 W'])

  await page.clock.runFor(2000)
  await expect(page.getByText('N/A', { exact: true })).toHaveCount(4)
  await expect(units).toHaveCount(0)
  await expect(watts).toHaveCount(0)
  await expect(page.getByText('Online', { exact: true })).toBeVisible()
  await expect(page.getByText('78%', { exact: true })).toBeVisible()
  await expect(page.getByText(/Data unavailable|Connection interrupted/)).toHaveCount(0)

  feed.advance(6000, { solar: 19_023, home: 6667, battery: -10_142.6, grid: -2213 })
  await expect(units).toHaveCount(4)
  await expect(page.getByText('19.0', { exact: true })).toBeVisible()
  await expect(watts).toHaveText(['19,023 W', '6,667 W', '10,143 W', '2,213 W'])
  await expect(page.getByText('N/A', { exact: true })).toHaveCount(0)
})

test('each tile holds its own last measurement for at most five seconds', async ({
  page,
  feed,
}) => {
  const now = feed.snapshot().now
  await page.clock.install({ time: now - 1000 })
  await page.clock.pauseAt(now)

  const connected = page.waitForResponse(/\/events\?range=1h$/)
  await page.goto('/wattsup')
  await connected

  feed.advance(3000, { solar: null, home: 0, battery: 923, grid: null })
  await expect(page.getByText('Discharging', { exact: true })).toBeVisible()
  await expect(page.getByText('Idle', { exact: true })).toBeVisible()
  await expect(page.getByText('18.4', { exact: true })).toBeVisible()
  await expect(page.getByText('Exporting', { exact: true })).toBeVisible()

  const missing = { solar: null, home: null, battery: null, grid: null }
  feed.advance(2000, missing)
  await page.getByLabel('History range').selectOption('3h')
  await expect(page).toHaveURL(/range=3h/)
  await expect(page.getByText('kW', { exact: true })).toHaveCount(4)
  await expect(page.getByText(wholeWatts)).toHaveText(['18,400 W', '0 W', '923 W', '2,200 W'])

  feed.advance(1, missing)
  await expect(page.getByText('N/A', { exact: true })).toHaveCount(2)
  await expect(page.getByText(wholeWatts)).toHaveText(['0 W', '923 W'])
  await expect(page.getByText('Discharging', { exact: true })).toBeVisible()
  await expect(page.getByText('Idle', { exact: true })).toBeVisible()
  await expect(page.getByText('Online', { exact: true })).toBeVisible()

  feed.advance(1000, { grid: 0 })
  await expect(page.getByText('kW', { exact: true })).toHaveCount(4)
  await expect(page.getByText('Charging', { exact: true })).toBeVisible()
  await expect(page.getByText('Exporting', { exact: true })).toHaveCount(0)
})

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
  await expect(page.getByText(wholeWatts)).toHaveCount(0)

  feed.show('normal')
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await expect(page.getByText('Exporting')).toBeVisible()
  await expect(page.getByText('Live')).toBeVisible()
  await expect(map).toHaveAttribute('data-zoom', 'changed')

  const power = page.getByRole('region', { name: 'Power history' })
  await expect(power.getByText('12:30', { exact: true })).toHaveCount(2)
})
