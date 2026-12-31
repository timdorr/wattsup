import { evaluate } from './dispatch.ts'
import { profile, type Training } from './profiles.ts'
import type { Site } from './solar'
import type { Source, Weather } from './types'

export type Prediction =
  | { status: 'unavailable'; reason: string }
  | {
      status: 'ready' | 'provisional'
      profile: ReturnType<typeof profile>
      plan: ReturnType<typeof evaluate>
    }

export function decide(
  start: number,
  site: Site,
  history: Training[],
  soc: number,
  source: Source,
  run?: Weather,
): Prediction {
  if (history.length < 7) return { status: 'unavailable', reason: 'insufficient history' }
  if (source !== 'A' && !run) return { status: 'unavailable', reason: 'no eligible run' }
  try {
    const p = profile(start, site, history, source, run)
    const plan = evaluate(start, p.solar, p.home, soc)
    return { status: p.reasons.length ? 'provisional' : 'ready', profile: p, plan }
  } catch {
    return { status: 'unavailable', reason: 'invalid model inputs' }
  }
}
