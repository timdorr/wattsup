import { defineRoutes, index, route } from '@reduxjs/waypoint'

const api = [
  route('api/v1/status', './routes/status.api.ts'),
  route('events', './routes/events.api.ts'),
  route('observation', './routes/observation.api.ts'),
]

export const routes = defineRoutes([
  index('./routes/dashboard.tsx'),
  ...api,
  route('wattsup', './routes/dashboard.tsx', api),
  route('wattsup/', './routes/redirect.api.ts'),
])
