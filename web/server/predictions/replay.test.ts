import { expect, test } from 'vitest'

import { replay, type Input } from './replay'
import { addDays, clock, evening, minute } from './clock'
import { archiveWindow } from './archive'
import { models, type Model } from './types'

const site = {
  latitude: 0,
  longitude: 0,
  azimuth: 180,
  tilt: 20,
  altitude: 0,
  dc_kw: 10,
  turbidity: Array(12).fill(3),
}

function sample(i: number): Input {
  const start = evening(addDays('2026-10-25', i))
  const { day, slots } = clock(start)
  const array = (n: number) => slots.map(() => n)
  const state = (time: number, soc: number) => ({
    observedAt: time - 4,
    soc,
    units: [1, 2, 3, 4].map((id) => ({ id, soc, at: time - id })),
  })
  const series = Array(slots.length / 12 + 1).fill(5)
  const run = (source: Model) => ({
    historical: true as const,
    source,
    selector: models[source],
    provider: 'Synthetic',
    provenance: 'single-run' as const,
    version: null,
    fetched: null,
    published: null,
    failures: [],
    ...archiveWindow(start, source)[0],
    weather: {
      ghi: series,
      temp: series,
      cloud: series,
      dni: series,
      dhi: series,
      humidity: series,
    },
  })
  return {
    day,
    snapshot: state(start - 5 * minute, 70),
    startState: state(start, 65),
    actual: {
      start,
      coverage: array(300),
      solar: array(0.1),
      home: array(0.2),
      soc: array(65),
      peak_export: array(0),
      peak_pv: array(2),
      soc0: array(65),
      soc1: array(65),
      min_soc: array(65),
      imported: array(0.02),
      exported: array(0),
      zero: array(0),
      discharge: array(0.1),
      below30_h: array(0),
    },
    weather: { IFS: run('IFS'), HRRR: run('HRRR') },
    manual: {
      target: null,
      initial_target: null,
      missing: [1, 2, 3, 4],
      disagreement: false,
      changed: false,
      changes: [],
      samples: [],
    },
  }
}

test('a replay uses only released history and available forecasts before scoring the day', async () => {
  const input = Array.from({ length: 9 }, (_, i) => sample(i))
  const today = input[8]

  async function run() {
    for await (const { day, data } of replay(site, input, evening('2026-11-15'))) {
      if (day === today.day) return data
    }
    throw new Error('Missing replay result')
  }

  // At 22:55 the previous delivery day is still in progress.
  today.weather.HRRR!.available = today.actual.start
  const result = await run()
  const { predictions, trainingDays } = result.replay
  expect(trainingDays).toEqual(input.slice(0, 7).map((d) => d.day))
  expect(predictions.IFS?.status).toBe('ready')
  expect(predictions.HRRR?.status).toBe('unavailable')
  expect(result.score.weather?.IFS?.low).toBeDefined()
  expect(result.score.manual).toBeNull()

  input[7].actual.solar.fill(80)
  today.actual.home.fill(10)
  today.manual.target = 85
  today.manual.missing = []
  const changed = await run()
  expect(changed.replay.predictions).toEqual(predictions)
  expect(changed.score.manual?.target).toBe(85)
})
