import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'

import type { Reading, Snapshot } from '../model.ts'

export function authorized(header: string | null, tokenFile?: string) {
  const bearer = /^Bearer ([a-zA-Z0-9_-]{32,128})$/i.exec(header ?? '')
  if (!tokenFile || !bearer) return false

  const digest = createHash('sha256').update(bearer[1]).digest()

  // Reading this small file on demand lets operators revoke a single client immediately.
  try {
    return readFileSync(tokenFile, 'utf8')
      .split('\n')
      .some((line) => {
        const match = /^\S+\s+([a-f0-9]{64})$/.exec(line.trim())
        return match !== null && timingSafeEqual(digest, Buffer.from(match[1], 'hex'))
      })
  } catch {
    return false
  }
}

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

export function statusResponse(
  request: Request,
  snapshot: () => Snapshot,
  tokenFile?: string,
): Response {
  const headers = new Headers({ 'Cache-Control': 'no-store' })

  if (!authorized(request.headers.get('Authorization'), tokenFile)) {
    headers.set('WWW-Authenticate', 'Bearer')
    return new Response(null, { status: 401, headers })
  }

  const data = status(snapshot())
  if (!data) {
    return Response.json({ error: 'No measurement yet' }, { status: 503, headers })
  }

  return Response.json(data, { headers })
}
