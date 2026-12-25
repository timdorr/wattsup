import { createSlice, type PayloadAction } from '@reduxjs/toolkit'
import { defineStore } from '@reduxjs/waypoint'

import type { Snapshot, Update } from './model'

export function mergeUpdate(previous: Snapshot | null, event: Update): Snapshot {
  const { first, from, ...snapshot } = event
  if (previous && event.now <= previous.now) return previous
  if (!previous || from === null) return snapshot

  const retained = previous.history.filter(
    (row) => first !== null && row.at >= first && row.at < from,
  )
  return { ...snapshot, history: retained.concat(snapshot.history) }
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
