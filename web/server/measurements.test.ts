import { describe, expect, test } from 'vitest'

import { type Metric, readings, recentPower } from './measurements.ts'
import { parseSite, readSite } from './site.ts'

const site = readSite('site.example.json')

function sweep(device: number, time = 0): Metric[] {
  const raw = new Map([
    [178, 110],
    [169, 0],
    [186, 1000],
    [187, 200],
    [188, 0],
    [190, -100],
    [184, 65],
  ])

  return Array.from(raw, ([register_address, value], i) => ({
    time: new Date(time + i * 50),
    device_id: device,
    register_address,
    value,
  }))
}

function samples() {
  return [1, 2, 3, 4].flatMap((device) => sweep(device, device * 500))
}

describe('site measurements', () => {
  test('sums separate contributions, correcting units just once and preserving zero', () => {
    const rows = samples()
    const raw = structuredClone(rows)

    const last = readings(site, rows, 0).at(-1)

    expect(last).toEqual({
      at: 2300,
      solar: 4800,
      home: 4400,
      battery: -400,
      grid: 0,
      solarAt: 2200,
      homeAt: 2000,
      batteryAt: 2250,
      gridAt: 2050,
      soc: 65,
      socAt: 2300,
      utility: null,
      backup: false,
    })
    expect(rows).toEqual(raw)
  })

  test('keeps fractional battery watts and the actual charge timestamp', () => {
    const profile = structuredClone(site)
    profile.battery.wattsPerUnit = 0.125
    const rows = samples()
    rows.find((row) => row.register_address === 190)!.value = -101
    const next = sweep(1, 2900).filter((row) => row.register_address === 186)

    const last = readings(profile, [...rows, ...next], 0).at(-1)
    expect(last).toMatchObject({ at: 3000, socAt: 2300, battery: -50.125 })
  })

  test('a newer PV frame cannot make the previous grid observation new', () => {
    const rows = samples()
    const next = sweep(1, 2900).filter((row) => row.register_address === 186)

    const frames = readings(site, [...rows, ...next], 0)
    expect(frames.at(-1)).toMatchObject({
      at: 3000,
      solarAt: 3000,
      homeAt: 2000,
      batteryAt: 2250,
      gridAt: 2050,
      grid: 0,
    })
  })

  test('partial sweeps update only measured display values and never rewind a channel', () => {
    const first = readings(site, samples(), 0).at(-1)!
    const before = recentPower([first])
    const power = recentPower(
      [
        {
          ...first,
          at: 3500,
          home: 0,
          homeAt: 3400,
          battery: 600,
          batteryAt: 3300,
          grid: null,
          solar: null,
        },
        {
          ...first,
          at: 4100,
          home: null,
          battery: null,
          grid: -250,
          gridAt: 3900,
          solar: null,
        },
      ],
      before,
    )

    expect(power).toEqual({
      solar: { watts: 4800, at: 2200 },
      home: { watts: 0, at: 3400 },
      battery: { watts: 600, at: 3300 },
      grid: { watts: -250, at: 3900 },
    })
    expect(before.home).toEqual({ watts: 4400, at: 2000 })
    expect(recentPower([first], power)).toEqual(power)
  })

  test('archived display values use real per-channel times and cannot replace live measurements', () => {
    const values = { solar: 0, grid: 200, battery: -400, home: 600, soc: 70 }
    const bucket = {
      ...values,
      at: 0,
      min: values,
      max: values,
      measuredAt: { solar: 1000, grid: 2500, battery: 2000 },
    }
    const live = { grid: { at: 5000, watts: 0 } }

    expect(recentPower([bucket], live)).toEqual({
      solar: { at: 1000, watts: 0 },
      grid: live.grid,
      battery: { at: 2000, watts: -400 },
    })
  })

  test('uses signed watts per unit and only enabled PV inputs', () => {
    const profile = structuredClone(site)
    profile.solar.inputs = [{ device: 2, registers: [187] }]
    profile.battery.wattsPerUnit = -1

    const rows = samples()
    for (const row of rows) {
      if (row.register_address === 169) row.value = -7
    }

    expect(readings(profile, rows, 0).at(-1)).toMatchObject({
      solar: 200,
      grid: -280,
      battery: 400,
    })
  })

  test('uses the latest copy of a shared meter once, and capacity-weights independent banks', () => {
    const profile = structuredClone(site)
    profile.home.meters = [[1, 2, 3, 4]]
    profile.soc.banks = [
      { devices: [1, 2], usableKwh: 10 },
      { devices: [3, 4], usableKwh: 30 },
    ]

    const rows = samples()
    for (const row of rows) {
      if (row.register_address === 178 && row.device_id === 4) row.value = 25
      if (row.register_address === 184) row.value = row.device_id <= 2 ? 10 : 90
    }

    expect(readings(profile, rows, 0).at(-1)).toMatchObject({ home: 250, soc: 70 })
  })

  test('missing PV does not erase independent measurements', () => {
    const rows = samples().filter((row) => row.device_id !== 2 || row.register_address !== 187)

    expect(readings(site, rows, 0).at(-1)).toMatchObject({
      solar: null,
      home: 4400,
      grid: 0,
      battery: -400,
    })
  })

  test('ages out a device without inventing a partial sum or a device alert', () => {
    const rows = [...sweep(1), ...sweep(2, 3000), ...sweep(3, 3400), ...sweep(4, 3800)]

    expect(readings(site, rows, 3000).at(-1)).toMatchObject({
      solar: null,
      home: null,
      grid: null,
      battery: null,
      soc: 65,
    })

    expect(
      readings(
        site,
        rows.filter((row) => row.register_address === 184),
        0,
      ),
    ).toEqual([])
  })

  test('rejects double-counting and unspecified relative capacities at startup', () => {
    const profile = structuredClone(site)
    profile.soc.banks = [{ devices: [1] }, { devices: [2] }]
    expect(() => parseSite(profile)).toThrow(/capacities/)

    profile.soc.banks = [{ devices: [1] }]
    profile.home.meters = [[1, 2], [1]]
    expect(() => parseSite(profile)).toThrow(/Repeated/)
  })

  test('meter inference is opt-in and display interpolation has a hard upper bound', () => {
    const { exchange, ...legacy } = site
    expect(parseSite(legacy).exchange).toBeUndefined()
    expect(parseSite({ ...legacy, exchange: {} }).exchange).toEqual(exchange)

    for (const bad of [{ minimumW: 0 }, { confirmMs: -1 }, { holdMs: Infinity }]) {
      expect(() => parseSite({ ...site, exchange: bad })).toThrow()
    }

    expect(parseSite({ ...site, chartGapMs: 60_000 }).chartGapMs).toBe(60_000)
    for (const chartGapMs of [60_001, -1, 0, 0.5]) {
      expect(() => parseSite({ ...site, chartGapMs })).toThrow()
    }
  })
})
