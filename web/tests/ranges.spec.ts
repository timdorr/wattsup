import { expect } from '@playwright/test'

import { test } from './browser.ts'

import { rangeOptions } from '../ranges.ts'

test('range bookmarks work under the mount and preserve other parameters', async ({
  page,
  feed,
}) => {
  const selector = page.getByRole('combobox', { name: 'History range' })
  feed.show('dip')
  await page.goto('/wattsup?range=bad&tag=a&tag=b')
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
  await page.goto('/?range=1h')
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

test('two viewers can browse separate ranges', async ({ browser, baseURL }) => {
  const tv = await browser.newPage({ baseURL })
  const phone = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } })
  try {
    await Promise.all([tv.goto('/wattsup?range=7d'), phone.goto('/wattsup')])

    await phone.getByRole('combobox').selectOption('24h')
    await expect(phone).toHaveURL(/range=24h/)
    await expect(tv.getByRole('combobox')).toHaveValue('7d')
  } finally {
    await tv.close()
    await phone.close()
  }
})
