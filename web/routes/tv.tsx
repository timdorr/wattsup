import { response } from '@reduxjs/waypoint'

import { Dashboard } from '../app/tv/Dashboard'
import { useTelemetry } from '../app/useTelemetry'
import { runtime } from '../runtime.server'

export function loader({ request }: Route.LoaderArgs) {
  const scenario = new URL(request.url).searchParams.get('scenario') ?? 'normal'
  const snapshot = runtime().snapshot(scenario)

  return response({ snapshot }, { headers: { 'Cache-Control': 'no-store' } })
}

export default function TV({ data }: Route.Props) {
  const telemetry = useTelemetry(data.snapshot)

  return (
    <>
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>WattsUp</title>

      <Dashboard {...telemetry} />
    </>
  )
}
