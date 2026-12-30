import { useEffect, useState } from 'react'

import { action, response, useNavigate, useNavigation } from '@reduxjs/waypoint'

import { dashboardApi, useLiveQuery } from '../app/api'
import { Dashboard } from '../app/dashboard/Dashboard'
import favicon from '../app/favicon.ico'
import { defaultRange, parseRange, tailMs, type RangeKey } from '../app/ranges'
import { weatherUrl } from '../server/dashboard'
import { canEditTarget, setTarget } from '../server/target'
import type { AppStore } from '../store'

const queries = dashboardApi.endpoints

export async function loader({ request, search, store }: Route.LoaderArgs<AppStore>) {
  const range = parseRange(search.range)
  await Promise.all([
    store.dispatch(queries.live.initiate(range)),
    store.dispatch(queries.chart.initiate(range)),
  ])

  return response(
    { range, weatherUrl, editable: canEditTarget(request) },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export const actions = {
  setTarget: action({ handler: setTarget }),
}

export type SetTarget = Route.Action<'setTarget'>

// Use elapsed time to age the server's readings between successful polls.
function useElapsed(since = 0) {
  const [time, setTime] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => setTime(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  return Math.max(0, time - since)
}

export default function DashboardRoute({ actions, data }: Route.Props) {
  const { range, weatherUrl } = data
  const query = useLiveQuery(range, { pollingInterval: 1000 })
  const live = query.currentData
  const elapsed = useElapsed(query.fulfilledTimeStamp)
  const now = live ? live.now + elapsed : (query.startedTimeStamp ?? 0)

  // Retry history sooner if the live window no longer overlaps the chart.
  const { currentData: chart } = queries.chart.useQueryState(range)
  const behind = !chart || (live && live.now - chart.now > tailMs)
  queries.chart.useQuerySubscription(range, { pollingInterval: behind ? 1000 : 60_000 })

  const navigate = useNavigate()
  const { destination } = useNavigation()
  const pendingRange = destination
    ? parseRange(new URL(destination, location.origin).searchParams.get('range'))
    : null

  function changeRange(next: RangeKey) {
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
        setTarget={data.editable ? actions.setTarget : undefined}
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
