import type { RequestMiddleware } from '@reduxjs/waypoint'

import { parseRange } from './ranges.ts'
import { runtime } from './runtime.server.ts'
import { statusResponse } from './server/status.ts'

export const middleware: RequestMiddleware[] = [
  ({ request }) => {
    const url = new URL(request.url)
    if (url.pathname === '/wattsup/') {
      return new Response(null, { status: 308, headers: { Location: '/wattsup' + url.search } })
    }

    const path = url.pathname.replace(/^\/wattsup\//, '/')
    if (path !== '/api/v1/status' && path !== '/events') return

    if (request.method !== 'GET') {
      return new Response(null, {
        status: 405,
        headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
      })
    }

    if (path === '/events') {
      const ranges = url.searchParams.getAll('range')
      const range = parseRange(ranges.length === 1 ? ranges[0] : null)
      return runtime().events(
        request.signal,
        range,
        url.searchParams.get('scenario') ?? 'normal',
      )
    }

    return statusResponse(runtime().snapshot())
  },
]
