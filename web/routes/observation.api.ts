import { isObservationRange } from '../app/ranges'
import { observation } from '../server/telemetry.server'

export function loader({ search }: Route.LoaderArgs) {
  const headers = { 'Cache-Control': 'no-store' }
  const at = Number(search.at)

  if (!Number.isSafeInteger(at) || at <= 0 || !isObservationRange(search.range)) {
    return new Response(null, { status: 400, headers })
  }

  return Response.json(observation(at, search.range), { headers })
}
