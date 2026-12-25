import type { Bucket, Values } from '../../model'

import { interpolatedValue } from './geometry'

export interface Observation extends Values {
  at: number
}

export function timeAt(
  position: number,
  start: number,
  end: number,
  x: (at: number) => number,
) {
  const fraction = (position - x(start)) / (x(end) - x(start))
  return Math.round(start + Math.max(0, Math.min(1, fraction)) * (end - start))
}

export function bucketAt(history: Bucket[], at: number, bucketMs: number) {
  const first = history[0]
  if (!first) return null

  // Missing intervals have their own empty buckets. Never borrow the
  // nearest nonempty value across a gap.
  const index = Math.floor((at - first.at) / bucketMs)
  const last = history.at(-1)
  if (last && at === last.at + bucketMs) return last

  const bucket = history[index]
  if (!bucket || at < bucket.at || at >= bucket.at + bucketMs) return null

  return bucket
}

export function representativeTime(bucket: Bucket, end: number, bucketMs: number) {
  const times = Object.values(bucket.measuredAt ?? {})
  const last = times.length ? Math.max(...times) : bucket.at + bucketMs

  return Math.min(end, last)
}

export function stepBucket(history: Bucket[], from: number | undefined, direction: 1 | -1) {
  const rows = direction === 1 ? history : history.slice().reverse()

  return rows.find((bucket) => {
    if (from !== undefined && direction * (bucket.at - from) <= 0) return false

    return [bucket.solar, bucket.home, bucket.grid, bucket.battery, bucket.soc].some(
      (value) => value !== null,
    )
  })
}

export function cursorReadings(
  direct: Values | null,
  history: Bucket[],
  at: number,
  end: number,
  bucketMs: number,
  gapMs: number,
) {
  const estimates = new Set<keyof Values>()
  const values: Values = { solar: null, home: null, battery: null, grid: null, soc: null }

  for (const key of ['solar', 'home', 'battery', 'grid', 'soc'] as const) {
    const reading = direct?.[key]
    if (reading != null) {
      values[key] = reading
      continue
    }

    const estimate = interpolatedValue(history, key, at, end, bucketMs, gapMs)
    if (estimate !== null) {
      estimates.add(key)
      values[key] = estimate
    }
  }

  return { values, estimates }
}

export function readingText(key: keyof Values, value: number | null) {
  if (value === null) return 'No reading'
  if (key === 'soc') return Math.round(value) + '%'

  const power = (Math.abs(value) / 1000).toFixed(2) + ' kW'
  if (key !== 'battery' && key !== 'grid') return power
  if (!value) return power + ' idle'

  if (key === 'battery') return power + (value > 0 ? ' discharging' : ' charging')
  return power + (value > 0 ? ' importing' : ' exporting')
}

interface Size {
  width: number
  height: number
}

export function tooltipPosition(
  plot: { top: number; bottom: number },
  x: number,
  tip: Size,
  viewport: Size,
  touch: boolean,
) {
  const gutter = 8
  const gap = touch ? 32 : 16
  const right = viewport.width - tip.width - gutter
  const bottom = viewport.height - tip.height - gutter
  const above = plot.top - tip.height - gap
  const below = plot.bottom + gap

  // On touchscreens leave the whole plot clear when there is room. In
  // landscape and on desktop use the side opposite the selected point.
  let left = x - tip.width / 2
  let top = (plot.top + plot.bottom - tip.height) / 2

  if (touch && above >= gutter) top = above
  else if (touch && below <= bottom) top = below
  else if (x + gap <= right) left = x + gap
  else if (x - gap - tip.width >= gutter) left = x - gap - tip.width
  else top = above >= gutter ? above : below

  return {
    left: Math.max(gutter, Math.min(right, left)),
    top: Math.max(gutter, Math.min(bottom, top)),
  }
}
