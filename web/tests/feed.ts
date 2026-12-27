import type { RecentPower, Snapshot, Values } from '../model.ts'
import type { RangeKey } from '../ranges.ts'
import { publish } from '../server/events.ts'
import { recentPower } from '../server/measurements.ts'
import { weatherUrl as windy } from '../server/site.ts'

import { fixture, fixtureObservation } from './fixtures.ts'

let scene = 'normal'
let offset = 0
let changes: Partial<Values> = {}
let power: RecentPower = {}

export function snapshot(range?: RangeKey) {
  const data = fixture(scene, range)
  data.staleMs = 8000
  data.now += offset
  if (data.reading) {
    data.reading.at += offset
    data.reading.solar = (data.reading.solar ?? 0) + offset / 10
    Object.assign(data.reading, changes)
    data.reading.gridAt = data.reading.grid === null ? null : data.reading.at

    power = recentPower([data.reading], power)
    data.recentPower = power
  }

  return data
}

let latest: Snapshot

export function current() {
  return latest
}

export let weatherUrl: string | undefined

export function observation(at: number) {
  return fixtureObservation(at, scene)
}

export function show(name: string) {
  scene = name
  changes = {}
  power = {}
  latest = snapshot()
}

export function advance(ms: number, values: Partial<Values> = {}) {
  changes = values
  offset += ms
  latest = snapshot()
  publish(snapshot)
}

export function reset(weather = true) {
  weatherUrl = weather ? windy({ latitude: 38.7, longitude: -9.1, zoom: 9 }) : undefined
  offset = 0
  show('normal')
}
