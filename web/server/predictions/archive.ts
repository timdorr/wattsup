import { hour, minute } from './clock.ts'
import { models, type Model } from './types.ts'
import { candidates, validate, type Run } from './weather.ts'

// Collection from an archive can happen long after a decision. Keep the
// download timestamp separate from the conservative publication estimate.
export interface ArchivedRun extends Omit<Run, 'fetched'> {
  historical: true
  fetched: number | null
  available: number
  provenance: 'seed' | 'cache' | 'single-run' | 'noaa'
  phase?: 'parallel' | 'operational'
}

// The public deterministic RRFS CONUS parallel feed preceded the operational
// cutover. The earlier experimental prototype is a different product.
export function rrfsPhase(run: number) {
  if (run < Date.UTC(2026, 7, 12, 12)) return null
  return run < Date.UTC(2026, 10, 3, 12) ? 'parallel' : 'operational'
}

export function archiveWindow(start: number, source: Model) {
  const cutoff = start - 5 * minute
  const delay = (source === 'HRRR' ? 3.5 : 7) * hour
  return candidates(start, cutoff - delay)
    .filter((run) => source !== 'RRFS' || rrfsPhase(run))
    .map((run) => ({ run, available: run + delay }))
}

export function archiveEligible(start: number, source: Model, packet: ArchivedRun) {
  const match = archiveWindow(start, source).find((item) => item.run === packet.run)
  if (
    !match ||
    packet.source !== source ||
    packet.selector !== models[source] ||
    packet.historical !== true ||
    !Number.isFinite(packet.available) ||
    packet.available < match.available ||
    packet.available >= start - 5 * minute ||
    (source === 'RRFS' && packet.phase !== rrfsPhase(packet.run))
  )
    return false

  if (
    packet.published !== null &&
    !(packet.run <= packet.published && packet.published <= packet.available)
  )
    return false

  if (packet.provenance === 'noaa' && (source !== 'RRFS' || packet.published === null))
    return false

  try {
    validate(packet.weather, start)
    return true
  } catch {
    return false
  }
}
