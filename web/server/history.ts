import {
  bucketMs,
  bucketCount,
  windowMs,
  type Bucket,
  type Reading,
  type Today,
  type Values,
} from '../model.ts'

const block = 5 * 60_000
const hour = 3_600_000

// Allow two staggered retries (p99 device interval ~7.6 s). Only interpolate
// between measured endpoints. A longer break contributes no energy.
export const maxGap = 15_000

function floor(time: number, size: number) {
  return Math.floor(time / size) * size
}

export function midnight(now: number, timeZone: string) {
  const date = new Intl.DateTimeFormat('en', { dateStyle: 'short', timeZone })
  const today = date.format(now)

  // Search for the first instant of this civil day. The offset at noon may
  // differ from that at midnight, and the previous day can be 23 or 25 hours.
  let left = now - 26 * hour
  let right = now

  while (left < right) {
    const middle = Math.floor((left + right) / 2)
    if (date.format(middle) === today) right = middle
    else left = middle + 1
  }

  return right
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

const empty: Values = { solar: null, home: null, battery: null, grid: null, soc: null }

export function buckets(rows: Reading[], now: number): Bucket[] {
  const first = floor(now, bucketMs) - (bucketCount - 1) * bucketMs
  const history = Array.from({ length: bucketCount }, (_, i) => ({
    at: first + i * bucketMs,
    ...empty,
    min: { ...empty },
    max: { ...empty },
  }))

  for (const row of rows) {
    const bucket = history[Math.floor((row.at - first) / bucketMs)]
    if (!bucket || row.at > now) continue

    for (const field of ['solar', 'home', 'battery', 'grid', 'soc'] as const) {
      const value = row[field]
      if (value === null) continue

      bucket[field] = value
      bucket.min[field] = Math.min(bucket.min[field] ?? Infinity, value)
      bucket.max[field] = Math.max(bucket.max[field] ?? -Infinity, value)
    }
  }

  return history
}

export function createHistory(timeZone: string) {
  const frames = new Map<number, Reading>()
  const totals = new Map<number, Today>()
  const local = new Intl.DateTimeFormat('en', { dateStyle: 'short', timeZone })
  let chart: Bucket[] | undefined
  let latest = -Infinity
  let date = ''
  let start = 0

  function record(rows: Reading[]) {
    for (const row of rows) {
      const second = floor(row.at, 1000)
      const existing = frames.get(second)
      if (existing && existing.at > row.at) continue

      chart = undefined
      frames.set(second, row)
      latest = Math.max(latest, row.at)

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

  function summary(now: number) {
    const end = Number.isFinite(latest) ? Math.min(now, latest) : now
    if (date !== local.format(now)) {
      date = local.format(now)
      start = midnight(now, timeZone)
      totals.clear()

      const oldest = Math.min(start, end - windowMs) - maxGap
      for (const time of frames.keys()) {
        if (time < oldest) frames.delete(time)
      }
    }

    const today = emptyTotals()

    for (let time = floor(start, block); time <= now; time += block) {
      let energy = totals.get(time)
      if (!energy) {
        const from = Math.max(start, time)
        const to = Math.min(time + block, now)

        const rows = range(from - maxGap, Math.min(to + maxGap, now))
        energy = integrate(rows, from, to)
        if (time + block + maxGap <= now) totals.set(time, energy)
      }

      today.solar += energy.solar
      today.home += energy.home
      today.imported += energy.imported
      today.exported += energy.exported
      today.incomplete ||= energy.incomplete
    }

    // All viewers share the same chart until new measurements arrive.
    if (!chart || chart.at(-1)?.at !== floor(end, bucketMs)) {
      chart = buckets(range(end - windowMs, end), end)
    }

    return { history: chart, today }
  }

  return { record, summary }
}
