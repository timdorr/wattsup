import { defineRoutes, index, route } from '@reduxjs/waypoint'

// Keep the public pathname intact so Waypoint can restore a cached tab.
export const routes = defineRoutes([
  index('./routes/dashboard.tsx'),
  route('wattsup', './routes/dashboard.tsx'),
])
