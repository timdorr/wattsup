import { createSlice, type PayloadAction } from '@reduxjs/toolkit'
import { defineStore } from '@reduxjs/waypoint'

import { powerChannels, type Bucket, type Snapshot, type Update } from './model'

export function mergeUpdate(previous: Snapshot | null, event: Update): Snapshot | null {
  const { first, reset, ...snapshot } = event
  if (previous && event.now < previous.now) return previous
  if (previous?.now === event.now && previous.range === event.range) return previous
  if (!previous) return reset ? snapshot : null
  if (!reset && previous.range !== snapshot.range) return previous

  // A new server process may still be warming its history on reconnect.
  // Keep any newer values the viewer already has, with their original age.
  const power = { ...snapshot.recentPower }
  for (const key of powerChannels) {
    const known = previous.recentPower[key]
    if (known && known.at > (power[key]?.at ?? -Infinity)) power[key] = known
  }
  snapshot.recentPower = power
  if (reset) return snapshot

  // Empty buckets are explicit. A delayed repair replaces only its own
  // timestamp, without erasing more recent measurements.
  const history = new Map<number, Bucket>()
  for (const bucket of previous.history) {
    if (first !== null && bucket.at >= first) history.set(bucket.at, bucket)
  }

  for (const bucket of snapshot.history) history.set(bucket.at, bucket)
  const daily = new Map(previous.dailyPower.map((point) => [point.at, point]))
  for (const point of snapshot.dailyPower) daily.set(point.at, point)

  return { ...snapshot, history: [...history.values()], dailyPower: [...daily.values()] }
}

const telemetry = createSlice({
  name: 'telemetry',
  initialState: null as Snapshot | null,
  reducers: {
    received: (state, action: PayloadAction<Update>) => mergeUpdate(state, action.payload),
  },
})

export const { received } = telemetry.actions

const createStore = defineStore({ reducer: { telemetry: telemetry.reducer } })

export default createStore

export type AppState = ReturnType<ReturnType<typeof createStore>['getState']>
