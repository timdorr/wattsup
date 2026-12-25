import type { RequestMiddleware } from '@reduxjs/waypoint'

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
      return runtime().events(request.signal, url.searchParams.get('scenario') ?? 'normal')
    }

    return statusResponse(runtime().snapshot('normal'))
  },
]
