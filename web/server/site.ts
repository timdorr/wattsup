import { readFileSync } from 'node:fs'

import * as v from 'valibot'

import { defaultThresholds } from '../app/thresholds'

const id = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535))
const devices = v.pipe(v.array(id), v.nonEmpty())
const wattsPerUnit = v.pipe(
  v.number(),
  v.finite(),
  v.check((value) => value !== 0),
)

function distinct(ids: number[]) {
  return new Set(ids).size === ids.length
}

const meter = v.strictObject({
  register: id,
  wattsPerUnit,
  meters: v.pipe(
    v.array(devices),
    v.nonEmpty(),
    v.check((groups) => distinct(groups.flat()), 'Repeated meter device'),
  ),
})

const input = v.strictObject({
  device: id,
  registers: v.pipe(v.array(id), v.nonEmpty(), v.check(distinct, 'Repeated PV register')),
})

const positive = v.pipe(v.number(), v.finite(), v.gtValue(0))
const socLimit = v.pipe(v.number(), v.minValue(0), v.maxValue(100))

const localHour = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(23))
const tou = v.strictObject({
  devices: v.pipe(devices, v.check(distinct, 'Repeated TOU device')),
  startRegister: id,
  endRegister: id,
  targetSocRegister: id,
  flagsRegister: id,
  chargeMask: v.optional(id, 1),
  maxAgeSeconds: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(10), v.maxValue(86_400)),
    180,
  ),
})

const gridCharging = v.pipe(
  v.strictObject({ startHour: localHour, endHour: localHour, tou: v.optional(tou) }),
  v.check(({ startHour, endHour }) => startHour !== endHour, 'Charging hours must differ'),
)

const bank = v.strictObject({
  devices,
  usableKwh: v.optional(positive),
})

// Bank usable energy weights the SOC measurement. Predictions use the
// full system capacity so the configured reserve is applied only once.
const battery = v.pipe(
  v.strictObject({
    ...meter.entries,
    capacityKwh: v.optional(positive),
    gridCharging: v.optional(gridCharging),
    minimumSoc: v.optional(socLimit, 20),
    maximumSoc: v.optional(socLimit, 100),
    deadbandW: v.optional(v.pipe(v.number(), v.finite(), v.minValue(0)), 100),
  }),
  v.check(
    ({ minimumSoc, maximumSoc }) => minimumSoc < maximumSoc,
    'minimumSoc must be less than maximumSoc',
  ),
)

function increasing(limits: number[]) {
  return limits.every((value, i) => i === 0 || value > limits[i - 1])
}

const percent = v.pipe(v.number(), v.gtValue(0), v.maxValue(100))
const twoLimits = v.strictTuple([positive, positive])
const threeLimits = v.strictTuple([positive, positive, positive])
const fourLimits = v.strictTuple([positive, positive, positive, positive])

const thresholds = v.pipe(
  v.strictObject({
    solarW: v.optional(fourLimits, defaultThresholds.solarW),
    homeW: v.optional(threeLimits, defaultThresholds.homeW),
    chargingW: v.optional(twoLimits, defaultThresholds.chargingW),
    dischargingW: v.optional(twoLimits, defaultThresholds.dischargingW),
    importingW: v.optional(threeLimits, defaultThresholds.importingW),
    exportingW: v.optional(twoLimits, defaultThresholds.exportingW),
    socPct: v.optional(v.strictTuple([percent, percent]), defaultThresholds.socPct),
  }),
  v.check(
    (bands) => Object.values(bands).every(increasing),
    'Thresholds must be strictly increasing',
  ),
)

const weather = v.strictObject({
  latitude: v.pipe(v.number(), v.minValue(-90), v.maxValue(90)),
  longitude: v.pipe(v.number(), v.minValue(-180), v.maxValue(180)),
  zoom: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(11)), 9),
})

const profile = v.strictObject({
  timeZone: v.string(),
  weather: v.optional(weather),
  thresholds: v.optional(thresholds, {}),
  chartGapMs: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(60_000)),
    15_000,
  ),
  solar: v.strictObject({
    wattsPerUnit,
    inputs: v.pipe(
      v.array(input),
      v.nonEmpty(),
      v.check((inputs) => distinct(inputs.map((i) => i.device)), 'Repeated PV device'),
    ),
  }),
  home: meter,
  grid: meter,
  battery,
  soc: v.strictObject({
    register: id,
    banks: v.pipe(
      v.array(bank),
      v.nonEmpty(),
      v.check((banks) => distinct(banks.flatMap((b) => b.devices)), 'Repeated SOC device'),
      v.check(
        (banks) => banks.length === 1 || banks.every((b) => b.usableKwh !== undefined),
        'Independent battery banks require usable capacities',
      ),
    ),
  }),
})

export type Site = v.InferOutput<typeof profile>

export type Tou = v.InferOutput<typeof tou>

export function telemetryRegisters({ home, battery, grid, soc, solar }: Site) {
  const meters = [home.register, battery.register, grid.register, soc.register]
  const pv = solar.inputs.flatMap((input) => input.registers)
  return [...new Set([...meters, ...pv])]
}

export function touRegisters(mapping: Tou) {
  const { startRegister, endRegister, targetSocRegister, flagsRegister } = mapping
  return [startRegister, endRegister, targetSocRegister, flagsRegister]
}

export function weatherUrl(center: Site['weather']) {
  if (!center) return undefined

  // Only these public map parameters leave the server. The origin and overlay are fixed.
  const params = new URLSearchParams({
    type: 'map',
    location: 'coordinates',
    metricRain: 'default',
    metricTemp: 'default',
    metricWind: 'default',
    zoom: String(center.zoom),
    overlay: 'satellite',
    level: 'surface',
    lat: String(center.latitude),
    lon: String(center.longitude),
  })

  return `https://embed.windy.com/embed.html?${params}`
}

export function parseSite(value: unknown): Site {
  const site = v.parse(profile, value)

  // Reject unknown zones before starting the sampler.
  new Intl.DateTimeFormat('en', { timeZone: site.timeZone })

  const mapping = site.battery.gridCharging?.tou
  if (mapping && !distinct([...telemetryRegisters(site), ...touRegisters(mapping)])) {
    throw new Error('TOU registers must be distinct from each other and telemetry registers')
  }

  return site
}

export function readSite(path: string): Site {
  return parseSite(JSON.parse(readFileSync(path, 'utf8')))
}
