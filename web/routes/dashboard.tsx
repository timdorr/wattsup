import { response, useNavigate, useNavigation } from '@reduxjs/waypoint'

import { Dashboard } from '../app/dashboard/Dashboard'
import favicon from '../app/favicon.ico'
import { useTelemetry } from '../app/useTelemetry'
import { defaultRange, parseRange, type RangeKey } from '../ranges'
import { runtime } from '../runtime.server'

export function loader({ search }: Route.LoaderArgs) {
  const range = parseRange(search.range)
  const { snapshot, weatherUrl } = runtime()

  return response(
    { snapshot: snapshot(range), weatherUrl },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

export default function DashboardRoute({ data }: Route.Props) {
  const telemetry = useTelemetry(data.snapshot)
  const navigate = useNavigate()
  const navigation = useNavigation()

  const destination = navigation.destination
  const pendingRange = destination
    ? parseRange(new URL(destination, window.location.href).searchParams.get('range'))
    : null

  function changeRange(range: RangeKey) {
    const url = new URL(window.location.href)
    if (range === defaultRange) url.searchParams.delete('range')
    else url.searchParams.set('range', range)

    navigate(url.pathname + url.search + url.hash, { scroll: false })
  }

  return (
    <>
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>WattsUp</title>
      <link rel="icon" href={favicon} sizes="16x16 32x32 48x48 64x64" />

      <Dashboard
        {...telemetry}
        weatherUrl={data.weatherUrl}
        onRangeChange={changeRange}
        pendingRange={pendingRange}
      />
    </>
  )
}
