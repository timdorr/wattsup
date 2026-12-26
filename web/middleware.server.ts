import type { RequestMiddleware } from '@reduxjs/waypoint'

import { isObservationRange, parseRange } from './ranges.ts'
import { runtime } from './runtime.server.ts'
import { statusResponse } from './server/status.ts'

export const middleware: RequestMiddleware[] = [
  ({ request }) => {
    const url = new URL(request.url)
    if (url.pathname === '/wattsup/') {
      return new Response(null, { status: 308, headers: { Location: '/wattsup' + url.search } })
    }

    const path = url.pathname.replace(/^\/wattsup\//, '/')
    if (!['/api/v1/status', '/events', '/observation'].includes(path)) return

    if (request.method !== 'GET') {
      return new Response(null, {
        status: 405,
        headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
      })
    }

    if (path === '/api/v1/status') return statusResponse(runtime().snapshot())

    const ranges = url.searchParams.getAll('range')
    const range = ranges.length === 1 ? ranges[0] : null
    if (path === '/events') return runtime().events(request.signal, parseRange(range))

    const at = Number(url.searchParams.get('at'))
    const headers = { 'Cache-Control': 'no-store' }
    if (!Number.isSafeInteger(at) || at <= 0 || !isObservationRange(range)) {
      return new Response(null, { status: 400, headers })
    }

    return Response.json(runtime().observation(at, range), { headers })
  },
]
