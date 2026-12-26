import { expect } from '@playwright/test'

import { test } from './browser.ts'

const wholeWatts = /^\d[\d,]* W$/
const dataWarning = /Data delayed|Data unavailable|Connection interrupted/

test('a silent feed keeps the last four readings and warns after fifteen seconds', async ({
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
  const last = ['18,401 W', '6,200 W', '10,000 W', '2,200 W']

  // Wait for an actual update before simulating silence. A reconnect must
  // not reset the age of that measurement by replaying the same snapshot.
  feed.advance(1, { solar: 18_401 })
  await expect(units).toHaveCount(4)
  await expect(watts).toHaveText(last)

  await page.clock.fastForward(14_000)
  await expect(page.getByText(dataWarning)).toHaveCount(0)
  await expect(units).toHaveCount(4)
  await expect(watts).toHaveText(last)

  await page.clock.runFor(1000)
  await expect(page.getByText('Connection interrupted')).toBeVisible()
  await expect(page.getByText('Unknown', { exact: true })).toBeVisible()
  await expect(page.getByText(/to (full|20%)/)).toHaveCount(0)
  await expect(page.getByText('N/A', { exact: true })).toHaveCount(0)
  await expect(units).toHaveCount(4)
  await expect(watts).toHaveText(last)

  feed.advance(15_000, { solar: 19_023, home: 6667, battery: -10_142.6, grid: -2213 })
  await expect(page.getByText('19.0', { exact: true })).toBeVisible()
  await expect(watts).toHaveText(['19,023 W', '6,667 W', '10,143 W', '2,213 W'])
  await expect(page.getByText(dataWarning)).toHaveCount(0)
  await expect(page.getByText('Online', { exact: true })).toBeVisible()
})

test('a range change preserves each reading and the age of the delayed channels', async ({
  page,
  feed,
}) => {
  const now = feed.snapshot().now
  await page.clock.install({ time: now - 1000 })
  await page.clock.pauseAt(now)

  const connected = page.waitForResponse(/\/events\?range=1h$/)
  await page.goto('/wattsup')
  await connected

  const partial = { solar: null, home: 0, battery: 923, grid: null }
  feed.advance(14_999, partial)
  await expect(page.getByText('Discharging', { exact: true })).toBeVisible()
  await expect(page.getByText('Idle', { exact: true })).toBeVisible()
  await expect(page.getByText('Exporting', { exact: true })).toBeVisible()
  await expect(page.getByText(dataWarning)).toHaveCount(0)

  const nextStream = page.waitForResponse(/\/events\?range=3h$/)
  await page.getByLabel('History range').selectOption('3h')
  await nextStream
  await expect(page).toHaveURL(/range=3h/)
  await expect(page.getByText(dataWarning)).toHaveCount(0)

  feed.advance(1, partial)
  await expect(page.getByText('Data delayed', { exact: true })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Solar, Grid')
  await expect(page.getByTitle(/Last known reading/)).toHaveCount(2)
  await expect(page.getByText('18.4', { exact: true })).toHaveClass(/text-muted/)
  await expect(page.getByText('2.2', { exact: true })).toHaveClass(/text-muted/)
  await expect(page.getByText('0.9', { exact: true })).not.toHaveClass(/text-muted/)
  await expect(page.getByText('kW', { exact: true })).toHaveCount(4)
  await expect(page.getByText(wholeWatts)).toHaveText(['18,400 W', '0 W', '923 W', '2,200 W'])

  feed.advance(1000, { grid: 0 })
  await expect(page.getByText('Charging', { exact: true })).toBeVisible()
  await expect(page.getByText('Exporting', { exact: true })).toHaveCount(0)
  await expect(page.getByText(dataWarning)).toHaveCount(0)
})

test('fresh SOC updates cannot mask a loss of all four power readings', async ({
  page,
  feed,
}) => {
  const connected = page.waitForResponse(/\/events\?range=1h$/)
  await page.goto('/wattsup')
  await connected

  const missing = { solar: null, home: null, battery: null, grid: null }
  feed.advance(15_000, { ...missing, soc: 79 })
  await expect(page.getByText('79%', { exact: true })).toBeVisible()
  await expect(page.getByText('Data unavailable', { exact: true })).toBeVisible()
  await expect(page.getByText(wholeWatts)).toHaveText([
    '18,400 W',
    '6,200 W',
    '10,000 W',
    '2,200 W',
  ])

  feed.advance(60_000, { ...missing, soc: 80 })
  await expect(page.getByText('80%', { exact: true })).toBeVisible()
  await expect(page.getByText('kW', { exact: true })).toHaveCount(4)
  await expect(page.getByText('Data unavailable', { exact: true })).toBeVisible()

  feed.advance(1000)
  await expect(page.getByText('78%', { exact: true })).toBeVisible()
  await expect(page.getByText(dataWarning)).toHaveCount(0)
})

test('wake replaces retained readings and history without replacing the map', async ({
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
  await expect(page.getByText('N/A')).toHaveCount(0)
  await expect(page.getByText('3.3', { exact: true })).toBeVisible()
  await expect(page.getByText('Importing')).toBeVisible()
  await expect(page.getByText(wholeWatts)).toHaveText([
    '2,700 W',
    '10,000 W',
    '4,000 W',
    '3,300 W',
  ])

  feed.show('normal')
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await expect(page.getByText('Exporting')).toBeVisible()
  await expect(page.getByText('Live')).toBeVisible()
  await expect(map).toHaveAttribute('data-zoom', 'changed')

  const power = page.getByRole('region', { name: 'Power history' })
  await expect(power.getByText('12:30', { exact: true })).toHaveCount(2)
})
