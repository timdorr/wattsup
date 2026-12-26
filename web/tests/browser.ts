import { once } from 'node:events'

import { test as base, type BrowserContextOptions, type Page } from '@playwright/test'
import { createWaypointServer } from '@reduxjs/waypoint-server'

import type { RecentPower, Values } from '../model.ts'
import type { RangeKey } from '../ranges.ts'
import { createEvents } from '../server/events.ts'
import { recentPower } from '../server/measurements.ts'
import { weatherUrl } from '../server/site.ts'

import { fixture, fixtureObservation } from './fixtures.ts'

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

// Each test has its own loopback server. Only the data provider is replaced.
// The production loader, middleware, browser bundle and SSE transport are real.
function createFeed() {
  const stream = createEvents()
  let scene = 'normal'
  let offset = 0
  let changes: Partial<Values> = {}
  let power: RecentPower = {}

  function snapshot(range?: RangeKey) {
    const data = fixture(scene, range)
    data.staleMs = 8000
    data.now += offset
    if (data.reading) {
      data.reading.at += offset
      data.reading.solar = (data.reading.solar ?? 0) + offset / 10
      Object.assign(data.reading, changes)
      data.reading.gridAt = data.reading.grid === null ? null : data.reading.at

      power = recentPower([data.reading], power)
      data.recentPower = power
    }

    return data
  }

  return {
    weatherUrl: weatherUrl({ latitude: 38.7, longitude: -9.1, zoom: 9 }),
    snapshot,
    observation: (at: number) => fixtureObservation(at, scene),
    events: (signal: AbortSignal, range: RangeKey) => stream.connect(signal, snapshot(range)),
    show(name: string) {
      scene = name
      changes = {}
      power = {}
    },
    advance(ms: number, values: Partial<Values> = {}) {
      changes = values
      offset += ms
      stream.publish(snapshot)
    },
  }
}

export const test = base.extend<{
  feed: ReturnType<typeof createFeed>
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

  // Playwright reads fixture dependencies from the destructuring pattern.
  // oxlint-disable-next-line no-empty-pattern
  feed: async ({}, use) => {
    const feed = createFeed()
    await use(feed)
  },

  baseURL: async ({ feed }, use) => {
    Object.assign(globalThis, { wattsup: feed })
    const server = await createWaypointServer()
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test port')

    try {
      await use(`http://127.0.0.1:${address.port}`)
    } finally {
      server.close()
      server.closeAllConnections()
      Reflect.deleteProperty(globalThis, 'wattsup')
    }
  },
})
