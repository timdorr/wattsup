import type { Snapshot } from '../app/model'
import type { RangeKey } from '../app/ranges'
import { createHistory } from '../server/history'
import { recentPower } from '../server/measurements'
import { defaultThresholds } from '../app/thresholds'

const now = Date.parse('2026-01-15T12:30:00Z')
const reading = { at: now, solar: 18400, home: 6200, battery: -10000, grid: -2200, soc: 78 }
const history = createHistory('UTC')
history.record([reading])

export const observation = history.observation
export const weatherUrl = undefined

export function current() {
  return {
    now,
    reading,
    staleMs: 8000,
    grid: {
      state: 'up' as const,
      lastGood: now,
      since: null,
      lastDown: null,
      unavailableSince: null,
      outages: [],
    },
  }
}

export function snapshot(range: RangeKey): Snapshot {
  const { history: buckets, dailyPower, today } = history.summary(now, range)

  return {
    ...current(),
    range,
    history: buckets,
    dailyPower,
    today,
    recentPower: recentPower([reading]),
    prediction: null,
    timeZone: 'UTC',
    thresholds: defaultThresholds,
    historyLoading: false,
    chartGapMs: 15000,
  }
}
