import { once } from 'node:events'

import { test as base, type BrowserContextOptions, type Page } from '@playwright/test'
import { createWaypointServer } from '@reduxjs/waypoint-server'

import * as events from '../server/events.ts'

import * as data from './feed.ts'

// Keep the real cross-origin iframe and sandbox. Screenshots use a static
// placeholder so the tests never contact Windy or fetch live imagery.
async function interceptWindy(page: Page) {
  await page.route('https://embed.windy.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html>
        <style>
          body {
            margin: 0; min-height: 100vh; display: grid; align-content: space-between;
            justify-items: start; background: #183343; color: #e1ecf2;
            font: 600 clamp(12px, 3.6vw, 20px) system-ui;
          }
          span { margin: 2.5%; background: #101d2c; padding: .35em .7em; border-radius: .4em }
        </style>
        <span>Satellite</span>
        <span>Windy.com</span>`,
    }),
  )
}

export const test = base.extend<{
  feed: typeof data
  newPage: (options?: BrowserContextOptions) => Promise<Page>
}>({
  page: async ({ page }, use) => {
    await interceptWindy(page)
    await use(page)
  },

  // Additional viewers have independent browser contexts, including routes.
  newPage: async ({ browser, baseURL }, use) => {
    await use(async (options) => {
      const page = await browser.newPage({ baseURL, ...options })
      await interceptWindy(page)
      return page
    })
  },

  feed: data,

  baseURL: async ({ feed }, use) => {
    feed.reset()
    const server = await createWaypointServer(process.cwd(), 'test-results/app')
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test port')

    try {
      await use(`http://127.0.0.1:${address.port}`)
    } finally {
      server.close()
      server.closeAllConnections()
      events.close()
    }
  },
})
