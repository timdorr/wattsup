import { response, useNavigate, useNavigation } from '@reduxjs/waypoint'

import { Dashboard } from '../app/dashboard/Dashboard'
import favicon from '../app/favicon.ico'
import { useTelemetry } from '../app/useTelemetry'
import { defaultRange, parseRange, type RangeKey } from '../app/ranges'
import { snapshot, weatherUrl } from '../server/telemetry.server'

export function loader({ search }: Route.LoaderArgs) {
  return response(
    { snapshot: snapshot(parseRange(search.range)), weatherUrl },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

export default function DashboardRoute({ data }: Route.Props) {
  const telemetry = useTelemetry(data.snapshot)
  const navigate = useNavigate()
  const { destination } = useNavigation()

  const pendingRange = destination
    ? parseRange(new URL(destination, location.origin).searchParams.get('range'))
    : null

  function changeRange(range: RangeKey) {
    // Preserve repeated search parameters and the fragment in bookmarked URLs.
    const url = new URL(location.href)
    if (range === defaultRange) url.searchParams.delete('range')
    else url.searchParams.set('range', range)

    navigate(url.href, { scroll: false })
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
