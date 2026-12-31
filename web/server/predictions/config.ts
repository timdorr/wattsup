import { createHash } from 'node:crypto'

import type { Site } from './solar.ts'

export function validateSite(s: Site | undefined) {
  if (
    !s ||
    ![s.latitude, s.longitude, s.dc_kw, s.azimuth, s.tilt, s.altitude, s.derate ?? 0.92].every(
      Number.isFinite,
    ) ||
    Math.abs(s.latitude) > 90 ||
    Math.abs(s.longitude) > 180 ||
    s.dc_kw <= 0 ||
    !Array.isArray(s.turbidity) ||
    s.turbidity.length !== 12 ||
    s.turbidity.some((x) => !Number.isFinite(x) || x <= 0)
  ) {
    throw new Error('Invalid prediction site')
  }
  return s
}

export function siteId(site: Site) {
  return createHash('sha256')
    .update(JSON.stringify(site, Object.keys(site).sort()))
    .digest('hex')
}
