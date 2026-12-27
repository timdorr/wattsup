import { createSlice, type PayloadAction } from '@reduxjs/toolkit'
import { defineStore } from '@reduxjs/waypoint'

import { mergeUpdate, type Snapshot, type Update } from './app/model'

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
