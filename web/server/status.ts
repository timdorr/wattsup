import type { Reading, Snapshot } from '../model.ts'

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

export function status({ reading, now, staleMs, grid }: Snapshot) {
  const measured = reading?.at ?? grid.lastGood
  if (measured === null) return null

  const current = reading && now - measured <= staleMs ? reading : null
  const state = current ? grid.state : 'unknown'
  const battery = current?.battery ?? null
  const exchange = state === 'down' ? null : (current?.grid ?? null)

  return {
    measured_at: iso(measured),
    status: quality(current, state === 'down'),
    solar_w: magnitude(current?.solar ?? null),
    home_w: magnitude(current?.home ?? null),
    battery_w: magnitude(battery),
    battery_direction: direction(battery, 'discharging', 'charging'),
    battery_soc_pct: current?.soc ?? null,
    grid_w: magnitude(exchange),
    grid_direction: direction(exchange, 'importing', 'exporting'),
    grid_state: state,
    grid_outage_since: iso(grid.since),
  }
}

export function statusResponse(snapshot: Snapshot): Response {
  const headers = { 'Cache-Control': 'no-store' }
  const data = status(snapshot)
  if (!data) {
    return Response.json({ error: 'No measurement yet' }, { status: 503, headers })
  }

  return Response.json(data, { headers })
}
