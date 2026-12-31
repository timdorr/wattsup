import type { RequestMiddleware } from '@reduxjs/waypoint'

import { readings } from './app/api'
import './server/alerts'
import * as dashboard from './server/dashboard'
import { startPredictionScheduler } from './server/predictions/schedule'

if (import.meta.env.PROD) startPredictionScheduler()

const openReadings: RequestMiddleware = ({ context }) => {
  context.set(readings, dashboard)
}

export const middleware = [openReadings]
