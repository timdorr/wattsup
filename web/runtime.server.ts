import type { Snapshot } from './model.ts'
import { defaultRange, type RangeKey } from './ranges.ts'

import { demo } from './server/demo.ts'
import { createEvents } from './server/events.ts'
import { createMonitor, defaultWindows } from './server/incidents.ts'
import { createSource } from './server/postgres.ts'
import { startSampler } from './server/sampler.ts'
import { readSite } from './server/site.ts'

interface Runtime {
  snapshot(range?: RangeKey, scenario?: string): Snapshot
  events(signal: AbortSignal, range: RangeKey, scenario?: string): Response
  close(): Promise<void>
}

// The Node entry and Waypoint's bundled server modules share this one
// process-owned sampler. Request handlers never create or restart it.
const host = globalThis as typeof globalThis & { wattsup?: Runtime }

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error('Missing ' + name)
  return value
}

function liveRuntime() {
  const site = readSite(required('SITE_FILE'))
  const staleMs = Number(process.env.STALE_MS ?? 8000)
  if (!Number.isSafeInteger(staleMs) || staleMs <= 0) throw new Error('Invalid STALE_MS')

  const stateDirectory = required('STATE_DIRECTORY')
  const monitor = createMonitor({
    site: process.env.SITE_NAME ?? 'Home',
    timeZone: site.timeZone,
    staleMs,
    stateDirectory,
    webhook: process.env.DELIVERY === 'live' ? required('SLACK_WEBHOOK_URL') : undefined,
    windows: {
      lossMs: Number(process.env.LOSS_MS ?? defaultWindows.lossMs),
      restoreMs: Number(process.env.RESTORE_MS ?? defaultWindows.restoreMs),
      unavailableMs: Number(process.env.UNAVAILABLE_MS ?? defaultWindows.unavailableMs),
      recoverMs: Number(process.env.RECOVER_MS ?? defaultWindows.recoverMs),
    },
  })

  const source = createSource(site, required('DATABASE_URL'), stateDirectory)
  return startSampler(source, monitor, site.timeZone, staleMs, site.thresholds)
}

function demoRuntime(): Runtime {
  const stream = createEvents()
  return {
    snapshot: (range = defaultRange, scenario) => demo(scenario, range),
    events: (signal, range, scenario) => stream.connect(signal, demo(scenario, range)),
    async close() {},
  }
}

export function startRuntime(): Runtime {
  host.wattsup = process.env.WATTSUP_DEMO === '1' ? demoRuntime() : liveRuntime()
  return host.wattsup
}

export function runtime() {
  if (!host.wattsup) throw new Error('Sampler has not started')
  return host.wattsup
}
