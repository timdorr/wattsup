import type { BatteryEnergy, Bucket, PowerPoint, Reading, Today, Values } from '../app/model'
import {
  defaultRange,
  predictionRange,
  rangeSpec,
  type ObservationRange,
  type RangeKey,
} from '../app/ranges'
import { midnight } from '../app/time'

import {
  addBatterySample,
  type BatteryBlock,
  combineBattery,
  emptyBatteryBlock,
  maxGap,
  prependBatterySample,
} from './batteryEnergy'

const minimumSessionMs = 30_000

// null means a missing measurement cannot confirm or contradict this mode.
type SessionFilter = (row: Reading) => boolean | null

interface CachedSession {
  start: number
  end: number
  accepts: SessionFilter
  deadbandW: number
  energy: BatteryEnergy & { established: boolean; minSoc: number; maxSoc: number }
}

export const block = 5 * 60_000
const hour = 3_600_000

function floor(time: number, size: number) {
  return Math.floor(time / size) * size
}

function emptyTotals(): Today {
  return { solar: 0, home: 0, imported: 0, exported: 0, incomplete: false }
}

function addInterval(
  energy: Today,
  field: 'solar' | 'home' | 'grid',
  a: number,
  b: number,
  elapsed: number,
) {
  const kwhPerWatt = elapsed / hour / 1000
  const net = ((a + b) / 2) * kwhPerWatt

  if (field !== 'grid') {
    energy[field] += net
    return
  }

  // Integrate the two sides of a zero crossing separately. Import and
  // export in one interval must not cancel one another.
  const high = Math.max(a, b)
  const low = Math.min(a, b)

  if (low >= 0) energy.imported += net
  else if (high <= 0) energy.exported -= net
  else {
    const importing = high / (high - low)
    energy.imported += (high / 2) * importing * kwhPerWatt
    energy.exported += (-low / 2) * (1 - importing) * kwhPerWatt
  }
}

export function integrate(rows: Reading[], start: number, end: number): Today {
  const energy = emptyTotals()

  for (const field of ['solar', 'home', 'grid'] as const) {
    let previous: { at: number; watts: number } | undefined

    for (const row of rows) {
      const watts = row[field]
      if (watts === null) continue

      const before = previous
      previous = { at: row.at, watts }

      if (!before) {
        if (row.at > start) energy.incomplete = true
        continue
      }

      // Neighboring blocks share endpoints, but never count the same time twice.
      const from = Math.max(start, before.at)
      const to = Math.min(end, row.at)
      if (to <= from) continue

      const elapsed = row.at - before.at
      if (elapsed > maxGap) {
        energy.incomplete = true
        continue
      }

      const slope = (watts - before.watts) / elapsed
      const a = before.watts + slope * (from - before.at)
      const b = before.watts + slope * (to - before.at)
      addInterval(energy, field, a, b, to - from)
    }

    if (!previous || end - previous.at > maxGap) energy.incomplete = true
  }

  return energy
}

// The sparkline is a mean of measured power, independent of the integral.
// Zero belongs in the mean. Unobserved periods stay blank.
function dailyPoint(rows: Reading[], from: number, until: number): PowerPoint {
  function mean(field: 'solar' | 'home' | 'grid', sign = 1) {
    let sum = 0
    let count = 0

    for (const row of rows) {
      const watts = row[field]
      if (watts === null || row.at < from || row.at >= until) continue

      // Split import and export before averaging. Both use all measured grid samples.
      sum += field === 'grid' ? Math.max(0, sign * watts) : watts
      count++
    }

    return count ? Math.round(sum / count) : null
  }

  return {
    at: from,
    solar: mean('solar'),
    home: mean('home'),
    imported: mean('grid'),
    exported: mean('grid', -1),
  }
}

const fields = ['solar', 'home', 'battery', 'grid', 'soc'] as const
const empty: Values = { solar: null, home: null, battery: null, grid: null, soc: null }

function emptyBucket(at: number): Bucket {
  return { at, ...empty, min: { ...empty }, max: { ...empty } }
}

// Sample first, then reduce. This preserves a simultaneous site peak instead
// of adding the peaks of devices that may have occurred at different times.
function include(bucket: Bucket, row: Reading | Bucket) {
  for (const field of fields) {
    const value = row[field]
    if (value === null) continue

    const low = 'min' in row ? (row.min[field] ?? value) : value
    const high = 'max' in row ? (row.max[field] ?? value) : value

    const measured = 'min' in row ? row.measuredAt?.[field] : row.at
    if (measured !== undefined) {
      bucket.measuredAt ??= {}
      bucket.measuredAt[field] = measured
    }

    bucket[field] = value
    bucket.min[field] = Math.min(bucket.min[field] ?? Infinity, low)
    bucket.max[field] = Math.max(bucket.max[field] ?? -Infinity, high)
  }
}

export function compactHour(rows: Reading[], start: number) {
  const result = Array.from({ length: hour / block }, (_, i) => emptyBucket(start + i * block))

  for (const row of rows) {
    const bucket = result[Math.floor((row.at - start) / block)]
    if (bucket) include(bucket, row)
  }

  return result
}

// Retain enough aligned seconds for the longest local day plus the
// interpolation boundary and all sub-five-minute charts.
export function hotStart(now: number) {
  return floor(now, hour) - 26 * hour
}

export function archiveStart(now: number) {
  return floor(now - rangeSpec('30d').windowMs, hour)
}

export function createHistory(timeZone: string) {
  const frames = new Map<number, Reading>()
  const totals = new Map<number, { energy: Today; power: PowerPoint }>()
  const closed = new Map<number, Bucket>()
  const batteryBlocks = new Map<number, Map<number, BatteryBlock>>()
  const sessions = new Map<number, CachedSession>()
  const projections = new Map<RangeKey, { end: number; energy: BatteryEnergy }>()
  const local = new Intl.DateTimeFormat('en', { dateStyle: 'short', timeZone })
  let latest = -Infinity
  let earliest = Infinity
  let date = ''
  let start = 0

  // Only compute resolutions in use. Each interval in the recent history
  // remains valid until its own readings change.
  const charts = new Map<number, Map<number, Bucket>>()

  function record(rows: Reading[]) {
    // A backfill can change the average without moving the window.
    if (rows.length) {
      projections.clear()
      sessions.clear()
    }

    for (const row of rows) {
      const second = floor(row.at, 1000)
      const existing = frames.get(second)
      if (existing && existing.at > row.at) continue

      frames.set(second, row)
      batteryBlocks.delete(floor(row.at, block))
      earliest = Math.min(earliest, second)
      latest = Math.max(latest, row.at)
      for (const [width, cache] of charts) cache.delete(floor(row.at, width))

      // Backfilled readings can also repair an interval crossing a block edge.
      totals.delete(floor(row.at - maxGap, block))
      totals.delete(floor(row.at + maxGap, block))
    }
  }

  function range(from: number, to: number) {
    const rows = []
    for (let time = floor(from, 1000); time <= to; time += 1000) {
      const row = frames.get(time)
      if (row && row.at <= to) rows.push(row)
    }

    return rows
  }

  function daily(now: number) {
    if (date !== local.format(now)) {
      date = local.format(now)
      start = midnight(now, timeZone)
      totals.clear()
    }

    const today = emptyTotals()
    const dailyPower: PowerPoint[] = []
    const end = Math.min(now, latest)
    today.incomplete = now - end > maxGap

    for (let time = floor(start, block); time <= end; time += block) {
      let entry = totals.get(time)
      if (!entry) {
        const from = Math.max(start, time)
        const to = Math.min(time + block, end)
        const rows = range(from - maxGap, Math.min(to + maxGap, end))

        entry = {
          energy: integrate(rows, from, to),
          power: dailyPoint(rows, from, time + block),
        }
        if (time + block + maxGap <= end) totals.set(time, entry)
      }

      const { power, energy } = entry
      dailyPower.push(power)
      today.solar += energy.solar
      today.home += energy.home
      today.imported += energy.imported
      today.exported += energy.exported
      today.incomplete ||= energy.incomplete
    }

    return { today, dailyPower }
  }

  // Charts up to three hours can inspect individual normalized observations.
  // Search a handful of in-memory seconds, regardless of pointer frequency.
  function observation(at: number, key: ObservationRange) {
    if (at < latest - rangeSpec(key).windowMs || at > latest) return null

    const tolerance = 2500
    let nearest: Reading | undefined
    for (const row of range(at - tolerance, at + tolerance)) {
      const distance = Math.abs(row.at - at)
      if (distance > tolerance) continue
      if (!nearest || distance < Math.abs(nearest.at - at)) nearest = row
    }

    if (!nearest) return null
    const { solar, home, battery, grid, soc } = nearest
    return { at: nearest.at, solar, home, battery, grid, soc }
  }

  function archive(buckets: Bucket[]) {
    for (const bucket of buckets) closed.set(bucket.at, bucket)
  }

  // The same five minutes have different weights in a one-hour and a
  // three-hour projection. Cache by block start, then by averaging window.
  function completedBatteryBlock(at: number, windowMs: number) {
    if (at + block <= earliest) return

    const byWindow = batteryBlocks.get(at) ?? new Map<number, BatteryBlock>()
    const cached = byWindow.get(windowMs)
    if (cached) return cached

    const result = emptyBatteryBlock(at + block, windowMs)
    for (const row of range(at, at + block - 1)) addBatterySample(result, row)
    byWindow.set(windowMs, result)
    batteryBlocks.set(at, byWindow)
    return result
  }

  function batteryEnergy(end: number, key: RangeKey): BatteryEnergy {
    const window = predictionRange(key)
    const cached = projections.get(window)
    if (cached?.end === end) return cached.energy

    // The first block is usually partial. Include the preceding observation
    // so a trapezoid crossing the window boundary can be clipped exactly.
    const { windowMs } = rangeSpec(window)
    const start = end - windowMs
    const first = floor(start, block)
    const total = emptyBatteryBlock(end, windowMs)
    for (const row of range(first - maxGap, first + block - 1)) {
      addBatterySample(total, row, start)
    }

    // Reuse complete blocks regardless of chart resolution. Joining the
    // endpoints handles both bucket crossings and gaps between hours.
    const last = floor(end, block)
    for (let at = first + block; at < last; at += block) {
      const part = completedBatteryBlock(at, windowMs)
      if (part) combineBattery(total, part, start)
    }

    // Include the observation at the rolling end, never extrapolate past it.
    for (const row of range(last, end)) addBatterySample(total, row, start)

    const { wattHours, coveredMs, weightedPowerW } = total
    const energy = { wattHours, coveredMs, weightedPowerW }
    projections.set(window, { end, energy })
    return energy
  }

  // Matching samples bound the session. Integrate signed battery power
  // between them using the selected range's decay and each timestamp once.
  function session(
    from: number,
    end: number,
    windowMs: number,
    accepts: SessionFilter,
    deadbandW = 0,
  ) {
    const start = Math.max(from, end - windowMs)
    const cached = sessions.get(windowMs)
    if (
      cached?.start === start &&
      cached.end === end &&
      cached.accepts === accepts &&
      cached.deadbandW === deadbandW
    ) {
      return cached.energy
    }

    let total = { ...emptyBatteryBlock(end, windowMs), minSoc: Infinity, maxSoc: -Infinity }
    let latestRun: typeof total | undefined
    const pending: { at: number; watts: number }[] = []
    let previousAt = Infinity
    let recent = 0
    let matching = 0

    function direction(watts: number) {
      return Math.abs(watts) <= deadbandW ? 0 : Math.sign(watts)
    }

    for (let time = floor(end, 1000); time >= floor(start, 1000); time -= 1000) {
      const last = total.first?.at ?? end
      if (last - time >= maxGap + 1000) break
      const row = frames.get(time)
      if (!row || row.battery === null || row.at > end) continue

      const at = row.batteryAt ?? row.at
      if (at < start || last - at > maxGap) break
      if (at >= previousAt) continue
      previousAt = at

      const accepted = accepts(row)
      if (accepted !== null && end - at <= minimumSessionMs) {
        recent++
        if (accepted) matching++
      }

      if (!accepted) {
        if (!total.first || !Number.isFinite(row.battery)) continue
        const sign = direction(row.battery)
        if (sign !== 0 && sign === direction(total.first.watts)) continue

        // A steady run has replaced cycling once it lasts longer than
        // the preceding cycle. Keep an isolated spike in the integral.
        if (sign !== 0 && latestRun && latestRun.coveredMs >= minimumSessionMs) {
          const cycleMs = total.coveredMs - latestRun.coveredMs
          if (latestRun.coveredMs > cycleMs) {
            total = latestRun
            break
          }
        }
        pending.push({ at, watts: row.battery })
        continue
      }

      // Integrate pauses and reversals only between matches within maxGap.
      // Only a reversal marks a possible boundary with the preceding run.
      if (pending.length) {
        if (!latestRun && pending.some((sample) => direction(sample.watts) !== 0)) {
          latestRun = { ...total }
        }
        for (const sample of pending) prependBatterySample(total, sample)
        pending.length = 0
      }

      if (row.soc !== null) {
        total.minSoc = Math.min(total.minSoc, row.soc)
        total.maxSoc = Math.max(total.maxSoc, row.soc)
      }
      prependBatterySample(total, { at, watts: row.battery })
    }

    const { weightedPowerW, wattHours, coveredMs, minSoc, maxSoc } = total

    // A mode can dominate the sample count while short reversals dominate
    // energy. Require both net and weighted power to support this direction.
    const sign = direction(total.last?.watts ?? 0)
    const established =
      coveredMs >= minimumSessionMs &&
      matching >= (2 * recent) / 3 &&
      direction(weightedPowerW) === sign &&
      direction((wattHours * hour) / coveredMs) === sign
    const energy = { weightedPowerW, wattHours, coveredMs, established, minSoc, maxSoc }
    sessions.set(windowMs, { start, end, accepts, deadbandW, energy })
    return energy
  }

  function expire(now: number) {
    const cutoff = hotStart(now)
    const oldest = archiveStart(now)

    // Compact before dropping the raw frames so the long charts keep moving
    // even on a server that hasn't restarted for several months.
    const hours = new Set<number>()
    for (const time of frames.keys()) {
      if (time < cutoff && time >= oldest) hours.add(floor(time, hour))
    }

    const compacted = []
    for (const at of hours) {
      const buckets = compactHour(range(at, at + hour - 1), at)
      archive(buckets)
      compacted.push(buckets)
    }

    earliest = Math.max(earliest, cutoff)
    for (const time of frames.keys()) if (time < cutoff) frames.delete(time)
    for (const time of closed.keys()) if (time < oldest) closed.delete(time)
    for (const time of batteryBlocks.keys()) if (time < cutoff) batteryBlocks.delete(time)
    for (const cache of charts.values()) cache.clear()

    return compacted
  }

  function chart(end: number, key: RangeKey) {
    const { bucketMs, bucketCount } = rangeSpec(key)
    const first = floor(end, bucketMs) - (bucketCount - 1) * bucketMs
    const width = Math.min(block, bucketMs)
    const cache = charts.get(width) ?? new Map<number, Bucket>()
    charts.set(width, cache)

    function segment(at: number) {
      const archived = width === block ? closed.get(at) : undefined
      const known = archived ?? cache.get(at)
      if (known) return known

      const bucket = emptyBucket(at)
      if (at + width <= earliest) return bucket

      for (const row of range(at, Math.min(end, at + width - 1))) include(bucket, row)
      cache.set(at, bucket)
      return bucket
    }

    return Array.from({ length: bucketCount }, (_, i) => {
      const at = first + i * bucketMs
      if (width === bucketMs) return segment(at)

      const bucket = emptyBucket(at)
      for (let time = at; time < at + bucketMs && time <= end; time += width) {
        include(bucket, segment(time))
      }
      return bucket
    })
  }

  function summary(now: number, key: RangeKey = defaultRange) {
    const end = Number.isFinite(latest) ? Math.min(now, latest) : now
    return {
      history: chart(end, key),
      ...daily(now),
      batteryEnergy: batteryEnergy(end, key),
    }
  }

  return { record, archive, expire, summary, observation, session }
}
