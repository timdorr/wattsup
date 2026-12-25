import { once } from 'node:events'

import { test as base } from '@playwright/test'
import { createWaypointServer } from '@reduxjs/waypoint-server'

import type { RangeKey } from '../ranges.ts'
import { createEvents } from '../server/events.ts'

import { fixture, fixtureObservation } from './fixtures.ts'

// Each test has its own loopback server. Only the data provider is replaced.
// The production loader, middleware, browser bundle and SSE transport are real.
function createFeed() {
  const stream = createEvents()
  let scene = 'normal'
  let offset = 0

  function snapshot(range?: RangeKey) {
    const data = fixture(scene, range)
    data.now += offset
    if (data.reading) {
      data.reading.at += offset
      data.reading.solar = (data.reading.solar ?? 0) + offset / 10
    }

    return data
  }

  return {
    snapshot,
    observation: (at: number) => fixtureObservation(at, scene),
    events: (signal: AbortSignal, range: RangeKey) => stream.connect(signal, snapshot(range)),
    show(name: string) {
      scene = name
    },
    advance(ms: number) {
      offset += ms
      stream.publish(snapshot)
    },
  }
}

export const test = base.extend<{ feed: ReturnType<typeof createFeed> }>({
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
