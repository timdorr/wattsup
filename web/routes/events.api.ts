import { parseRange } from '../app/ranges'
import { subscribe } from '../server/events'
import { snapshot } from '../server/telemetry.server'

export function loader({ request, search }: Route.LoaderArgs) {
  const body = subscribe(request.signal, snapshot(parseRange(search.range)))
  if (!body) return new Response(null, { status: 503 })

  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  })
}
