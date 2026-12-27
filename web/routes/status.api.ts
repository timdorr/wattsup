import { response } from '@reduxjs/waypoint'

import type { Reading } from '../app/model'
import { current } from '../server/telemetry.server'

function magnitude(value: number | null) {
  return value === null ? null : Math.round(Math.abs(value))
}

function direction(value: number | null, positive: string, negative: string) {
  if (value === null) return null
  if (magnitude(value) === 0) return 'idle'
  return value > 0 ? positive : negative
}

function iso(time: number | null) {
  return time === null ? null : new Date(time).toISOString()
}

function quality(current: Reading | null, down: boolean) {
  if (!current) return 'stale'
  if (!down && current.grid === null) return 'partial'

  const required = [current.solar, current.home, current.battery, current.soc]
  return required.includes(null) ? 'partial' : 'live'
}

export function loader() {
  const headers = { 'Cache-Control': 'no-store' }
  const { reading, now, staleMs, grid } = current()
  const measured = reading?.at ?? grid.lastGood
  if (measured === null) {
    return response({ error: 'No measurement yet' }, { status: 503, headers })
  }

  const fresh = reading && now - measured <= staleMs ? reading : null
  const state = fresh ? grid.state : 'unknown'
  const battery = fresh?.battery ?? null
  const exchange = state === 'down' ? null : (fresh?.grid ?? null)

  return response(
    {
      measured_at: iso(measured),
      status: quality(fresh, state === 'down'),
      solar_w: magnitude(fresh?.solar ?? null),
      home_w: magnitude(fresh?.home ?? null),
      battery_w: magnitude(battery),
      battery_direction: direction(battery, 'discharging', 'charging'),
      battery_soc_pct: fresh?.soc ?? null,
      grid_w: magnitude(exchange),
      grid_direction: direction(exchange, 'importing', 'exporting'),
      grid_state: state,
      grid_outage_since: iso(grid.since),
    },
    { headers },
  )
}
