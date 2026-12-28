import { response } from '@reduxjs/waypoint'

import { gridState, isFresh } from '../app/freshness'
import type { Channel } from '../server/db'
import { status } from '../server/dashboard'

function magnitude(value: number | null) {
  return value === null ? null : Math.round(Math.abs(value))
}

function direction(value: number | null, positive: string, negative: string) {
  if (value === null) return null
  if (magnitude(value) === 0) return 'idle'
  return value > 0 ? positive : negative
}

export async function loader() {
  const headers = { 'Cache-Control': 'no-store' }
  const { latest = {}, outage = null } = (await status()) ?? {}
  const now = Date.now()

  const measured = Math.max(...Object.values(latest).map(({ at }) => at))
  if (!Number.isFinite(measured)) {
    return response({ error: 'No measurement yet' }, { status: 503, headers })
  }

  const value = (channel: Channel) => {
    const sample = latest[channel]
    return sample && isFresh(sample, now) ? sample.value : null
  }

  const state = gridState(latest, outage, now)
  const down = state === 'down'
  const battery = value('battery')
  const grid = down ? null : value('grid')
  const required = [value('solar'), value('home'), battery, value('soc')]
  if (!down) required.push(grid)

  let quality = required.includes(null) ? 'partial' : 'live'
  if (!isFresh({ at: measured }, now)) quality = 'stale'

  return response(
    {
      measured_at: new Date(measured).toISOString(),
      status: quality,
      solar_w: magnitude(value('solar')),
      home_w: magnitude(value('home')),
      battery_w: magnitude(battery),
      battery_direction: direction(battery, 'discharging', 'charging'),
      battery_soc_pct: value('soc'),
      grid_w: magnitude(grid),
      grid_direction: direction(grid, 'importing', 'exporting'),
      grid_state: state,
      grid_outage_since: outage && new Date(outage.start).toISOString(),
    },
    { headers },
  )
}
