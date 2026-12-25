import type { Reading, Snapshot } from '../model.ts'
import type { createMonitor } from './incidents.ts'
import type { createSource } from './postgres.ts'
import { createEvents } from './events.ts'

export function startSampler(
  source: ReturnType<typeof createSource>,
  monitor: ReturnType<typeof createMonitor>,
  timeZone: string,
  staleMs: number,
) {
  const stream = createEvents()
  let reading: Reading | null = null
  let complete: Reading | null = null
  let summary: ReturnType<typeof source.summary> | undefined
  let polling = false
  let failed = false
  let closed = false

  function snapshot(): Snapshot {
    const now = Date.now()
    summary ??= source.summary(now)

    // One Modbus retry can briefly leave only SOC aligned. Keep a coherent
    // frame for its original lifetime, never move its timestamp forward.
    const hold =
      reading &&
      complete &&
      now - complete.at <= staleMs &&
      reading.utility === complete.utility &&
      reading.backup === complete.backup &&
      [reading.solar, reading.home, reading.grid, reading.battery].every(
        (value) => value === null,
      )

    return {
      now,
      timeZone,
      staleMs,
      demo: false,
      reading: hold ? complete : reading,
      grid: monitor.status(now),
      ...summary,
    }
  }

  async function poll() {
    polling = true
    let rows: Reading[] = []

    try {
      rows = await source.poll(Date.now())
      if (failed) console.info('Telemetry query recovered')
      failed = false
    } catch {
      if (!failed) console.warn('Telemetry query failed')
      failed = true
    } finally {
      polling = false
    }

    if (closed) return

    summary = undefined
    const now = Date.now()

    for (const row of rows) {
      if (row.at > now || now - row.at > staleMs) continue
      if (reading && row.at <= reading.at) continue
      if (!reading && row.at < (monitor.status(now).lastGood ?? 0)) continue

      reading = row

      const power = [row.solar, row.home, row.grid, row.battery]
      if (power.some((value) => value !== null)) {
        complete = power.includes(null) || row.soc === null ? null : row
      }

      monitor.observe(row, now)
    }

    stream.publish(snapshot())
  }

  // A blocked database must not stop aging or incident evaluation.
  function tick() {
    summary = undefined
    monitor.observe(null, Date.now())

    if (polling) stream.publish(snapshot())
    else void poll()
  }

  const timer = setInterval(tick, 1000)
  void poll()

  return {
    snapshot,
    events: (signal: AbortSignal): Response => stream.connect(signal, snapshot()),
    async close() {
      closed = true
      clearInterval(timer)
      monitor.close()
      await source.close()
    },
  }
}
