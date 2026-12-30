import { setTimeout } from 'node:timers/promises'

import { response, type ActionArgs } from '@reduxjs/waypoint'
import postgres from 'postgres'

import { currentSchedule } from '../app/freshness'

import { schedule } from './dashboard'

const url = process.env.WATTSUP_COMMAND_DATABASE_URL
const commands = url
  ? postgres(url, {
      max: 1,
      fetch_types: false,
      connect_timeout: 2,
      connection: { statement_timeout: 2000 },
    })
  : null

export function canEditTarget(request: Request) {
  const { headers } = request
  const key = process.env.WATTSUP_PROXY_KEY
  const origin = process.env.WATTSUP_ORIGIN

  // Only the loopback proxy may attest that these headers came through Serve.
  if (!commands || !key || key.length < 32) return false
  if (!['127.0.0.1', '::1'].includes(process.env.HOST || '127.0.0.1')) return false
  if (headers.get('X-WattsUp-Proxy-Key') !== key || headers.has('Tailscale-Funnel-Request')) {
    return false
  }
  if (origin !== 'https://' + new URL(request.url).host) return false

  try {
    const caps = JSON.parse(headers.get('Tailscale-App-Capabilities') ?? '{}')
    const grants = caps?.['timdorr.com/cap/wattsup']
    return Array.isArray(grants) && grants.some((grant) => grant?.write === true)
  } catch {
    return false
  }
}

function invalid(message: string) {
  return response({ issues: [{ message }] }, { status: 422 })
}

function percentage(value: number) {
  return Number.isInteger(value) && value >= 20 && value <= 100
}

export async function setTarget(
  input: { target: number; expected: number },
  { request }: ActionArgs,
) {
  if (
    request.method !== 'POST' ||
    !commands ||
    !canEditTarget(request) ||
    request.headers.get('Origin') !== process.env.WATTSUP_ORIGIN
  ) {
    return new Response(null, { status: 403, headers: { 'Cache-Control': 'no-store' } })
  }
  if (!percentage(input?.target) || !percentage(input?.expected)) {
    return invalid('Enter a whole percentage from 20 to 100.')
  }

  const { target, expected } = input
  const current = currentSchedule(await schedule(undefined, true), Date.now())
  if (current.state !== 'ready' || current.targetSoc !== expected) {
    return invalid('The overnight schedule changed or is stale. Check the latest target.')
  }
  if (target === expected) return

  const [{ id }] = await commands<[{ id: string }]>`
    INSERT INTO public.tou_commands (slot, setting, value)
    VALUES (6, 'soc', ${target}) RETURNING id
  `

  const deadline = Date.now() + 8000
  let applied = false
  while (Date.now() < deadline) {
    await setTimeout(250)
    if (!applied) {
      const [row] = await commands<{ status: string }[]>`
        SELECT status FROM public.tou_commands WHERE id = ${id}
      `
      if (row?.status === 'failed') return invalid('The inverter could not apply this target.')
      if (row?.status === 'unverified') {
        return invalid('Write unverified. Check the next reading.')
      }
      if (row?.status !== 'applied') continue
      applied = true
    }

    // The collector can confirm the write before its telemetry buffer flushes.
    const updated = await schedule(undefined, true)
    if (updated.state === 'ready' && updated.targetSoc === target) return
  }

  if (!applied) return invalid('No confirmation yet. Check the next reading before retrying.')
  return 'Applied. Waiting for telemetry.'
}
