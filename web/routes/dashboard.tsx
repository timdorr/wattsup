import { useEffect, useState } from 'react'

import { response, useNavigate, useNavigation } from '@reduxjs/waypoint'

import { dashboardApi, useLiveQuery } from '../app/api'
import { Dashboard } from '../app/dashboard/Dashboard'
import favicon from '../app/favicon.ico'
import { defaultRange, parseRange, tailMs, type RangeKey } from '../app/ranges'
import { weatherUrl } from '../server/dashboard'
import type { AppStore } from '../store'

const queries = dashboardApi.endpoints

export async function loader({ search, store }: Route.LoaderArgs<AppStore>) {
  const range = parseRange(search.range)
  await Promise.all([
    store.dispatch(queries.live.initiate(range)),
    store.dispatch(queries.chart.initiate(range)),
  ])

  return response({ range, weatherUrl }, { headers: { 'Cache-Control': 'no-store' } })
}

// Both times come from the viewer's clock, so it does not have to be right.
function useElapsed(since = 0) {
  const [time, setTime] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => setTime(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  return Math.max(0, time - since)
}

export default function DashboardRoute({ data }: Route.Props) {
  const { range, weatherUrl } = data
  const query = useLiveQuery(range, { pollingInterval: 1000 })
  const live = query.currentData
  const elapsed = useElapsed(query.fulfilledTimeStamp)
  const now = live ? live.now + elapsed : (query.startedTimeStamp ?? 0)

  // After a break in the live updates, the points before their tail are missing too.
  const { currentData: chart } = queries.chart.useQueryState(range)
  const behind = !chart || (live && live.now - chart.now > tailMs)
  queries.chart.useQuerySubscription(range, { pollingInterval: behind ? 1000 : 60_000 })

  const navigate = useNavigate()
  const { destination } = useNavigation()
  const pendingRange = destination
    ? parseRange(new URL(destination, location.origin).searchParams.get('range'))
    : null

  function changeRange(next: RangeKey) {
    // Keep the other search parameters and the fragment of a bookmarked URL.
    const url = new URL(location.href)
    if (next === defaultRange) url.searchParams.delete('range')
    else url.searchParams.set('range', next)

    navigate(url.href, { scroll: false })
  }

  return (
    <>
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>WattsUp</title>
      <link rel="icon" href={favicon} sizes="16x16 32x32 48x48 64x64" />

      <Dashboard
        live={live}
        chart={chart}
        range={range}
        now={now}
        reconnecting={query.error !== undefined}
        weatherUrl={weatherUrl}
        pendingRange={pendingRange}
        onRangeChange={changeRange}
      />
    </>
  )
}
