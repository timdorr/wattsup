import { models, type Model } from '../../app/predictions/types'

import { addDays, evening, hour, minute } from './clock'
import { comparison } from './evaluation'
import { frozenDay, type Prediction } from './issue'
import { training } from './profiles'
import type { Site } from './solar'
import * as store from './store'
import * as telemetry from './telemetry'
import { sources, type Source } from './types'
import type { Weather } from './weather'

// Only completed days can supply manual decisions, outcomes and calibration.
export async function settle(site: Site, day: string, at: number) {
  const start = evening(addDays(day, -1))
  const end = evening(day)
  if (at < end + 10 * minute || (await store.records(day, 'evaluation')).length) return

  const actual = await telemetry.day(start)
  const state = await telemetry.snapshot(start)
  const reason = !state ? 'boundary SOC' : telemetry.exclusion(actual)
  if (!state || reason) {
    if (at < end + 48 * hour) {
      const totals = reason && telemetry.interpolatedEnergy(actual, start, reason)
      if (totals) {
        const { target } = await telemetry.manual(start)
        telemetry.pendingTotals.set(day, { ...totals, target })
      } else telemetry.pendingTotals.delete(day)
      return
    }
    const data = {
      score: { day, status: 'invalid' },
      reason,
      actual,
      manual: await telemetry.manual(start),
    }
    await store.append(day, [{ kind: 'evaluation', data }])
    telemetry.pendingTotals.delete(day)
    return
  }

  const frozen = await frozenDay(site, start)
  const forecasts: Partial<Record<Source, Prediction>> = {}
  const runs: Partial<Record<Model, Weather>> = {}
  if (frozen) {
    const rows = await store.records<Prediction>(day, 'forecast')
    for (const source of sources) {
      const row = rows.find((r) => r.source === source)
      if (!row || row.at >= start) continue
      const { data } = row
      if (
        data.version === frozen.version &&
        data.issued >= frozen.captured &&
        data.issued < start
      )
        forecasts[source] = data
    }
    for (const model of models) runs[model] = frozen.runs[model]?.weather
  }

  const manual = await telemetry.manual(start)
  const evaluation = comparison(actual, state.soc, manual.target, forecasts)
  const input = await training(start, site, actual, runs)
  await store.append(day, [
    { kind: 'evaluation', data: { ...evaluation, actual, state, manual } },
    { kind: 'history', data: { input, site: site.id } },
  ])
  telemetry.pendingTotals.delete(day)
}
