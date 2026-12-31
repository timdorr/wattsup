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
const series = () => Array.from({ length: 10 }, (_, i) => sample(i))
const now = evening('2026-11-15')
async function collect<T>(rows: AsyncIterable<T>) {
  const entries: T[] = []
  for await (const row of rows) entries.push(row)
  return entries
}

test('replay excludes the in-progress day and never sees its own outcome or later weather', async () => {
  const input = series()
  const rows = await collect(replay(site, input, now))
  expect(rows[7].data.replay.predictions.A?.status).toBe('unavailable')
  const original = rows[8].data.replay
  expect(original.trainingDays).toEqual(input.slice(0, 7).map((d) => d.day))
  expect(original.predictions.IFS?.status).toBe('ready')
  expect(original.predictions.RRFS?.status).toBe('unavailable')
  expect(rows[8].data.score.manual).toBeNull()
  expect(rows[8].data.score.measured?.imports).toBeGreaterThan(0)
  input[7].actual.solar.fill(80)
  input[8].actual.home.fill(10)
  input[8].startState!.soc = 55
  input[8].manual.target = 85
  input[9].weather.IFS!.weather.ghi.fill(0)
  const changed = await collect(replay(site, input, now))
  expect(changed[8].data.replay.predictions).toEqual(original.predictions)
})

test('source gaps and rejected late runs do not drop peers, or promote inferred targets over readings', async () => {
  const input = series()
  input[8].evidence = { target: 90, basis: 'confirmed' }
  input[8].weather.HRRR!.available = input[8].actual.start
  input[9].evidence = { target: 85, basis: 'charge plateau' }
  input[9].manual.target = 62
  input[9].manual.missing = []
  const rows = await collect(replay(site, input, now))
  expect(rows[8].data.replay.predictions.HRRR?.status).toBe('unavailable')
  expect(rows[8].data.score.weather?.IFS?.low).toBeDefined()
  expect(rows[8].data.manual.basis).toBe('confirmed')
  expect(rows[9].data.manual).toMatchObject({ basis: 'recorded', target: 62 })
  expect(rows[9].data.score.manual?.target).toBe(62)
})

test('stale snapshots and invalid telemetry remain distinct and cannot be repaired by hindsight', async () => {
  const input = series()
  input[8].snapshot!.units[1].at -= 16_000
  input[9].actual.coverage[0] = 0
  const rows = await collect(replay(site, input, now))
  expect(rows[8].data.replay.predictions.A).toMatchObject({ reason: 'missing snapshot SOC' })
  expect(rows[9].data.replay.predictions.A?.status).toBe('ready')
  expect(rows[9].data.score.status).toBe('invalid')
  await expect(collect(replay(site, [input[0]], input[0].actual.start))).rejects.toThrow()
})

test('replay requires the newest bank value and rejects post-cutoff samples', async () => {
  const input = series()
  input[8].snapshot!.units[0].soc++
  input[9].snapshot!.units[3].at += 5
  const rows = await collect(replay(site, input, now))
  for (const row of rows.slice(8)) {
    expect(row.data.replay.predictions.IFS).toMatchObject({ reason: 'missing snapshot SOC' })
  }
})

test('one short, corroborated net zero permits scoring but not live-style training', async () => {
  const data = series()
  const day = data[5].actual
  day.zero[100] = 12
  day.imported[100] = 0.01
  day.exported[100] = 0.01
  const rows = await collect(replay(site, data, now))
  expect(rows[5].data.replay.reviewed).toBe(true)
  expect(rows[9].data.replay.trainingDays).not.toContain(data[5].day)
  day.zero[101] = 30
  expect((await collect(replay(site, data, now)))[5].data.score.status).toBe('invalid')
})

test('disagreement prevents inference even if a plateau looks convincing', async () => {
  const data = series()
  const day = data[9]
  day.evidence = { target: 80, basis: 'discharge plateau' }
  day.manual.samples = [
    { id: 1, at: day.actual.start, target: 75 },
    { id: 2, at: day.actual.start, target: 80 },
  ]
  day.manual.disagreement = true
  const rows = await collect(replay(site, data, now))
  expect(rows[9].data.score.manual).toBeNull()
  expect(rows[9].data.score.status).toBe('complete')
})
