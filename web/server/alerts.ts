import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { isFresh } from '../app/freshness'
import { timeZone } from '../app/time'

import * as dashboard from './dashboard'
import type { Outage } from './db'

interface State {
  lastReading: number
  dataLostSince: number | null
  outage: Outage | null
  unsent: { data?: string; grid?: string }
}

const local = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })

function duration(ms: number) {
  if (ms < 60_000) return `${Math.round(ms / 1000)} seconds`
  const minutes = Math.round(ms / 60_000)

  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

function checkData(state: State, now: number) {
  const { dataLostSince, lastReading } = state

  if (dataLostSince === null && now - lastReading >= 30_000) {
    state.dataLostSince = lastReading
    return `Solar monitoring data unavailable · Last reading at ${local.format(lastReading)}`
  }

  if (dataLostSince !== null && now - lastReading < 10_000) {
    state.dataLostSince = null
    const elapsed = duration(lastReading - dataLostSince)
    return `Solar monitoring restored at ${local.format(lastReading)} · Data unavailable for ${elapsed}`
  }
}

function checkGrid(state: State, newest: Outage | null, battery: string) {
  const saved = state.outage

  // Late readings can erase the saved outage and leave an older one as the newest.
  if (!newest || (saved && newest.lastDown < saved.start)) return

  const known = saved !== null && newest.start <= saved.lastDown
  const start = known ? saved.start : newest.start
  state.outage = { ...newest, start }

  if (newest.end === null) {
    return known ? undefined : `Grid outage at ${local.format(start)}${battery}`
  }
  if (known && saved.end !== null) return

  const elapsed = duration(newest.end - start)
  return `Grid restored at ${local.format(newest.end)} · Outage lasted ${elapsed}`
}

function failed(error: unknown) {
  console.error(error)
  return null
}

export function createAlerts(
  path: string,
  site: string,
  readers: Pick<typeof dashboard, 'latest' | 'outages'>,
  send: (text: string) => Promise<number>,
) {
  let state: State | null = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null

  function save() {
    writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600, flush: true })
    renameSync(`${path}.tmp`, path)
  }

  return async function check(now: number) {
    const [latest, outages] = await Promise.all([
      readers.latest().catch(failed),
      readers.outages().catch(failed),
    ])

    const lastReading = latest && Math.max(...Object.values(latest).map(({ at }) => at))

    // Whatever is going on at the first check is not news.
    if (!state) {
      if (!lastReading || !outages) return
      const dataLostSince = now - lastReading < 30_000 ? null : lastReading
      state = { lastReading, dataLostSince, outage: outages.at(-1) ?? null, unsent: {} }
    }

    if (lastReading) state.lastReading = lastReading
    const data = checkData(state, now)
    if (data) state.unsent.data = `${site} · ${data}`

    if (outages && state.dataLostSince === null) {
      const soc = latest?.soc
      const battery = soc && isFresh(soc, now) ? ` · Battery ${soc.value}%` : ''
      const grid = checkGrid(state, outages.at(-1) ?? null, battery)
      if (grid) state.unsent.grid = `${site} · ${grid}`
    }

    save()

    for (const kind of ['data', 'grid'] as const) {
      const text = state.unsent[kind]
      if (!text) continue

      // The error is dropped because it can contain the webhook URL.
      const status = await send(text).catch(() => 0)
      if ([0, 408, 429].includes(status) || status >= 500) continue

      if (status >= 400) console.warn(`Slack rejected the ${kind} alert`)
      delete state.unsent[kind]
      save()
    }
  }
}

async function post(webhook: string, text: string) {
  const response = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  await response.body?.cancel()

  return response.status
}

async function repeat(check: (now: number) => Promise<void>) {
  for (;;) {
    await setTimeout(10_000)
    await check(Date.now()).catch(console.error)
  }
}

const webhook = process.env.SLACK_WEBHOOK_URL

if (webhook) {
  if (!/^https:\/\/hooks\.slack\.com\/services\//.test(webhook)) {
    throw new Error('Invalid SLACK_WEBHOOK_URL')
  }

  const path = join(process.env.STATE_DIRECTORY!, 'alerts.json')
  const site = process.env.SITE_NAME ?? 'Home'
  void repeat(createAlerts(path, site, dashboard, (text) => post(webhook, text)))
}
