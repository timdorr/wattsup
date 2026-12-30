import { defineRoutes, index, route } from '@reduxjs/waypoint'

export const routes = defineRoutes([
  index('./routes/dashboard.tsx'),
  route('api/v1/status', './routes/status.api.ts'),
  route('wattsup', './routes/dashboard.tsx', [
    route('api/v1/status', './routes/status.api.ts'),
    route('live', './routes/live.api.ts'),
    route('chart', './routes/chart.api.ts'),
  ]),
  route('wattsup/predictions', './routes/predictions.tsx'),
  route('wattsup/predictions/data', './routes/predictions.api.ts'),
  route('wattsup/', './routes/redirect.api.ts'),
])
