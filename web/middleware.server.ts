import type { RequestMiddleware } from '@reduxjs/waypoint'

import { runtime } from './runtime.server.ts'
import { statusResponse } from './server/status.ts'

export const middleware: RequestMiddleware[] = [
  ({ request }) => {
    const url = new URL(request.url)
    if (url.pathname !== '/api/v1/status' && url.pathname !== '/events') return

    if (request.method !== 'GET') {
      return new Response(null, {
        status: 405,
        headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
      })
    }

    if (url.pathname === '/events') {
      return runtime().events(request.signal, url.searchParams.get('scenario') ?? 'normal')
    }

    return statusResponse(request, () => runtime().snapshot('normal'), process.env.TOKEN_FILE)
  },
]
