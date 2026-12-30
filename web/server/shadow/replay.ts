import { addDays, clock, evening, minute } from './clock.ts'
import { siteId } from './config.ts'
import { archiveEligible, type ArchivedRun } from './archive.ts'
import { decide, type Prediction } from './decision.ts'
import { comparison, type Settlement } from './evaluation.ts'
import { training, type Training } from './profiles.ts'
import { exclusion } from './quality.ts'
import type { Site } from './solar'
import type { Measured, manual, snapshot } from './telemetry'
import { providers, sources, type Model, type Source, type Weather } from './types.ts'

type State = Awaited<ReturnType<typeof snapshot>>
type Settings = Awaited<ReturnType<typeof manual>>
type Runs = Partial<Record<Model, ArchivedRun>>

export interface Input {
  day: string
  snapshot: State | null
  startState: State | null
  actual: Measured
  manual: Settings
  evidence?: { target: number; basis: 'confirmed' | 'charge plateau' | 'discharge plateau' }
  weather: Runs
}

// The database has measurement timestamps but no per-row arrival timestamp.
function fresh(state: State | null, at: number) {
  if (!state || state.units.length !== 4) return false
  const newest = state.units.reduce((a, b) => (a.at >= b.at ? a : b))
  return (
    state.soc === newest.soc &&
    state.units.every(
      (u, i) =>
        u.id === i + 1 &&
        Number.isInteger(u.soc) &&
        u.soc >= 20 &&
        u.soc <= 100 &&
        u.at <= at &&
        u.at > at - 15000,
    )
  )
}

function setting(input: Input, start: number) {
  const { manual, evidence } = input
  if (
    manual.target != null &&
    Number.isInteger(manual.target) &&
    manual.target >= 20 &&
    manual.target <= 100 &&
    !manual.changed &&
    !manual.disagreement &&
    !manual.missing.length
  )
    return { target: manual.target, basis: 'recorded' }
  const stop = start + clock(start).slots.indexOf(7 * 12) * 5 * minute
  if (
    !manual.samples.some((s) => s.at < stop) &&
    evidence &&
    Number.isInteger(evidence.target) &&
    evidence.target >= 20 &&
    evidence.target <= 100 &&
    ['confirmed', 'charge plateau', 'discharge plateau'].includes(evidence.basis)
  )
    return evidence
  return { target: null, basis: 'unknown' }
}

// A single, fully covered, low-power two-way exchange can briefly net to zero.
// This is the earlier reviewed sensitivity rule for historical outcomes only.
function isolatedZero(d: Measured) {
  const hits = d.zero.flatMap((s, i) => (s >= 10 ? [i] : []))
  const i = hits[0]
  return (
    hits.length === 1 &&
    d.zero[i] < 30 &&
    d.coverage[i] === 300 &&
    d.imported[i] > 0 &&
    d.exported[i] > 0 &&
    (d.imported[i] + d.exported[i]) * 12 <= 0.25 &&
    [i - 1, i + 1].every((j) => d.coverage[j] >= 240 && d.imported[j] + d.exported[j] > 0)
  )
}

export async function* replay(
  site: Site,
  inputs: AsyncIterable<Input> | Iterable<Input>,
  now: number,
) {
  const past: Training[] = []
  let previous = ''
  for await (const input of inputs) {
    const { day, snapshot: state, actual, startState } = input
    const start = evening(addDays(day, -1))
    const cutoff = start - 5 * minute
    if (day <= previous || actual.start !== start || clock(start).end + 10 * minute > now)
      throw new Error('Expected completed, ordered delivery dates')
    previous = day

    // Rebuild from released days only, independently of today's live calibration.
    const history = past.filter((d) => clock(d.start).end + 15 * minute < cutoff).slice(-365)
    const runs: Runs = {}
    const weather: Partial<Record<Model, Weather>> = {}
    for (const source of providers) {
      const run = input.weather[source]
      if (run && archiveEligible(start, source, run)) {
        runs[source] = run
        weather[source] = run.weather
      }
    }
    const predictions: Partial<Record<Source, Prediction>> = {}
    const hasState = fresh(state, cutoff)
    for (const source of sources) {
      predictions[source] =
        hasState && state
          ? decide(
              start,
              site,
              history,
              state.soc,
              source,
              source === 'A' ? undefined : weather[source],
            )
          : { status: 'unavailable', reason: 'missing snapshot SOC' }
    }

    // Only after every policy commits do we inspect the outcome or manual target.
    const reason = exclusion(actual)
    const reviewed = reason === 'possible outage' && isolatedZero(actual)
    const usable = fresh(startState, start)
    const manual = setting(input, start)
    const evaluation =
      (!reason || reviewed) && usable && startState
        ? comparison(actual, startState.soc, manual.target, predictions)
        : {
            score: { day, status: 'invalid' } as Settlement,
            reason: reason ?? 'missing initial SOC',
          }
    const data = {
      ...evaluation,
      site: siteId(site),
      actual,
      manual: { ...input.manual, ...manual },
      state: startState,
      replay: {
        cutoff,
        snapshot: state,
        reviewed,
        trainingDays: history.map((d) => clock(d.start).day),
        runs,
        predictions,
      },
    }
    yield { day, data }

    // Match settle(): only strictly valid observations become training pairs.
    if (!reason && usable)
      past.push(await training(start, site, actual, hasState ? weather : {}))
  }
}

export type Replay = ReturnType<typeof replay> extends AsyncGenerator<infer Row> ? Row : never
