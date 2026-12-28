import { defineStore } from '@reduxjs/waypoint'

import { dashboardApi } from './app/api'

const createStore = defineStore({ apis: [dashboardApi] })

export default createStore

export type AppStore = ReturnType<typeof createStore>
