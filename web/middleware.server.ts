import type { RequestMiddleware } from '@reduxjs/waypoint'

import { readings } from './app/api'
import './server/alerts'
import * as dashboard from './server/dashboard'
import { startShadow } from './server/shadow/schedule'

if (import.meta.env.PROD) startShadow()

const openReadings: RequestMiddleware = ({ context }) => {
  context.set(readings, dashboard)
}

export const middleware = [openReadings]
