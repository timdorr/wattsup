import type { Reading, Snapshot } from '../model.ts'
import { defaultRange, predictionRange, rangeSpec, type RangeKey } from '../ranges.ts'
import { defaultThresholds } from '../thresholds.ts'

import type { createMonitor } from './incidents.ts'
import type { createSource } from './postgres.ts'
import type { Site } from './site.ts'

import { chargingWindow, compareWithWindow } from './chargingWindow.ts'
import { createEvents } from './events.ts'
import { predictBattery } from './prediction.ts'

export function startSampler(
  source: ReturnType<typeof createSource>,
  monitor: ReturnType<typeof createMonitor>,
  site: Site,
  staleMs: number,
) {
  const { timeZone, thresholds = defaultThresholds, chartGapMs = 15000 } = site
  const nextCharge = chargingWindow(timeZone, site.battery.gridCharging)
  const stream = createEvents()
  let reading: Reading | null = null
  let complete: Reading | null = null
  const summaries = new Map<RangeKey, ReturnType<typeof source.summary>>()
  let polling = false
  let failed = false
  let closed = false

  function snapshot(range: RangeKey = defaultRange): Snapshot {
    const now = Date.now()
    let summary = summaries.get(range)
    if (!summary) {
      summary = source.summary(now, range)
      summaries.set(range, summary)
    }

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

    // A held power frame must not hide a newer SOC or extend its lifetime.
    const socAt = reading?.socAt ?? reading?.at
    const freshSoc = socAt !== undefined && now - socAt <= staleMs
    const soc = freshSoc ? (reading?.soc ?? null) : null
    const current = hold && complete ? { ...complete, soc, socAt } : reading

    const { batteryEnergy, predictionLoading, ...history } = summary
    const prediction =
      site.battery.capacityKwh === undefined
        ? null
        : predictBattery(
            site.battery,
            predictionLoading ? null : soc,
            batteryEnergy,
            rangeSpec(predictionRange(range)).windowMs,
          )

    return {
      now,
      timeZone,
      staleMs,
      chartGapMs,
      range,
      thresholds,
      reading: current,
      prediction: prediction && compareWithWindow(prediction, current, nextCharge(now)),
      grid: monitor.status(now),
      ...history,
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

    summaries.clear()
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

    stream.publish(snapshot)
  }

  // A blocked database must not stop aging or incident evaluation.
  function tick() {
    summaries.clear()
    monitor.observe(null, Date.now())

    if (polling) stream.publish(snapshot)
    else void poll()
  }

  const timer = setInterval(tick, 1000)
  void poll()

  return {
    snapshot,
    observation: source.observation,
    events: (signal: AbortSignal, range: RangeKey = defaultRange): Response =>
      stream.connect(signal, snapshot(range)),
    async close() {
      closed = true
      clearInterval(timer)
      monitor.close()
      await source.close()
    },
  }
}
