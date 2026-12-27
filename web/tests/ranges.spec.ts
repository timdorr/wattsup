import { expect } from '@playwright/test'

import { rangeOptions } from '../ranges.ts'

import { test } from './browser.ts'

for (const minutes of [5, 15, 30]) {
  const range = `${minutes}m`

  test(`the ${range} bookmark fits a phone and drives the battery average`, async ({
    newPage,
  }) => {
    const page = await newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    })
    const selector = page.getByRole('combobox', { name: 'History range' })

    await page.goto(`/wattsup?range=${range}&tag=phone`)
    await expect(selector).toHaveValue(range)
    await expect(page.getByText(`${range} avg`, { exact: true })).toBeVisible()
    await page.evaluate(() => document.fonts.ready)

    // A native select can clip the chosen text even when the page fits.
    const metrics = await selector.evaluate((select: HTMLSelectElement) => {
      const label = select.selectedOptions[0].text
      const style = getComputedStyle(select)
      const context = document.createElement('canvas').getContext('2d')!
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)

      return {
        label,
        text: context.measureText(label).width,
        available: select.clientWidth - padding,
        pageWidth: document.body.scrollWidth,
      }
    })
    expect(metrics.label).toBe(`Last ${minutes} minutes`)
    expect(metrics.text).toBeLessThanOrEqual(metrics.available + 1)
    expect(metrics.pageWidth).toBeLessThanOrEqual(390)

    const ready = page.waitForResponse('/wattsup/events?range=' + range)
    await page.reload()
    await ready
    await expect(selector).toHaveValue(range)
    await selector.selectOption('1h')
    await expect(page).toHaveURL('/wattsup?tag=phone')
    await expect(page.getByText('1h avg', { exact: true })).toBeVisible()
    await page.close()
  })
}

test('range bookmarks work under the mount and preserve other parameters', async ({
  page,
  feed,
}) => {
  const selector = page.getByRole('combobox', { name: 'History range' })
  feed.show('dip')

  // Server-rendered controls are visible before React attaches their handlers.
  const ready = page.waitForResponse('/wattsup/events?range=1h')
  await page.goto('/wattsup?range=bad&tag=a&tag=b')
  await ready
  await expect(selector).toHaveValue('1h')

  await page.evaluate(() => {
    document.body.dataset.session = 'current'
  })

  await selector.selectOption('3h')
  await expect(page).toHaveURL(/range=3h/)

  for (const range of rangeOptions) {
    await selector.selectOption(range)
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('range') === (range === '1h' ? null : range),
    )
    await expect(selector).toHaveValue(range)
    await expect(page.getByText('Importing')).toBeVisible()
    expect(new URL(page.url()).searchParams.getAll('tag')).toEqual(['a', 'b'])
  }

  await expect(page.locator('body')).toHaveAttribute('data-session', 'current')

  await page.reload()
  await expect(selector).toHaveValue('30d')
  await page.goBack()
  await expect(selector).toHaveValue('14d')
  await page.goForward()
  await expect(selector).toHaveValue('30d')
})

test('a later selection supersedes a slow loader without losing the previous display', async ({
  page,
}) => {
  const selector = page.getByRole('combobox', { name: 'History range' })
  const ready = page.waitForResponse('/events?range=1h')
  await page.goto('/?range=1h')
  await ready
  await expect(selector).toHaveValue('1h')

  const hold = Promise.withResolvers<void>()
  await page.route('**/*range=7d*', async (route) => {
    await hold.promise
    await route.continue()
  })
  const pending = page.waitForRequest((r) => r.url().includes('range=7d'))
  await selector.selectOption('7d')
  await pending
  await expect(page.getByText('Loading history…')).toBeVisible()
  await expect(page.getByText('Generating')).toBeVisible()
  await expect(page.locator('svg path[stroke-linecap="round"]').first()).toBeVisible()

  await selector.selectOption('12h')
  await expect(page).toHaveURL(/range=12h/)
  hold.resolve()
  await expect(selector).toHaveValue('12h')
})

test('two viewers can browse separate ranges', async ({ newPage }) => {
  const tv = await newPage()
  const phone = await newPage({ viewport: { width: 390, height: 844 } })
  try {
    await Promise.all([
      tv.waitForResponse('/wattsup/events?range=7d'),
      phone.waitForResponse('/wattsup/events?range=1h'),
      tv.goto('/wattsup?range=7d'),
      phone.goto('/wattsup'),
    ])

    await phone.getByRole('combobox').selectOption('24h')
    await expect(phone).toHaveURL(/range=24h/)
    await expect(tv.getByRole('combobox')).toHaveValue('7d')
  } finally {
    await tv.close()
    await phone.close()
  }
})
