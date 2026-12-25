import { createMonitor, defaultWindows } from './server/incidents.ts'
import { createSource } from './server/postgres.ts'
import { startSampler } from './server/sampler.ts'
import { readSite } from './server/site.ts'

// The Node entry and Waypoint's bundled server modules share this one
// process-owned sampler. Request handlers never create or restart it.
const host = globalThis as typeof globalThis & { wattsup?: ReturnType<typeof startSampler> }

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error('Missing ' + name)
  return value
}

export function startRuntime() {
  const site = readSite(required('SITE_FILE'))
  const staleMs = Number(process.env.STALE_MS ?? 8000)
  if (!Number.isSafeInteger(staleMs) || staleMs <= 0) throw new Error('Invalid STALE_MS')

  const stateDirectory = required('STATE_DIRECTORY')
  const database = required('DATABASE_URL')

  const monitor = createMonitor({
    site: process.env.SITE_NAME ?? 'Home',
    timeZone: site.timeZone,
    staleMs,
    exchange: site.exchange,
    stateDirectory,
    webhook: process.env.DELIVERY === 'live' ? required('SLACK_WEBHOOK_URL') : undefined,
    windows: {
      lossMs: Number(process.env.LOSS_MS ?? defaultWindows.lossMs),
      restoreMs: Number(process.env.RESTORE_MS ?? defaultWindows.restoreMs),
      unavailableMs: Number(process.env.UNAVAILABLE_MS ?? defaultWindows.unavailableMs),
      recoverMs: Number(process.env.RECOVER_MS ?? defaultWindows.recoverMs),
    },
  })

  const source = createSource(site, database, stateDirectory)
  host.wattsup = startSampler(
    source,
    monitor,
    site.timeZone,
    staleMs,
    site.thresholds,
    site.chartGapMs,
  )
  return host.wattsup
}

export function runtime() {
  if (!host.wattsup) throw new Error('Sampler has not started')
  return host.wattsup
}
