import type { Bucket, Reading, Snapshot, Values } from '../model.ts'
import { defaultRange, predictionRange, rangeSpec, type RangeKey } from '../ranges.ts'
import { addBatterySample, emptyBatteryBlock } from '../server/batteryEnergy.ts'
import { chargingWindow, compareWithWindow } from '../server/chargingWindow.ts'
import { recentPower } from '../server/measurements.ts'
import { predictBattery } from '../server/prediction.ts'
import { parseSite } from '../server/site.ts'

const devices = [1, 2, 3, 4]
const meters = devices.map((device) => [device])

export const site = parseSite({
  timeZone: 'UTC',
  solar: {
    wattsPerUnit: 1,
    inputs: devices.map((device) => ({ device, registers: [186, 187, 188] })),
  },
  home: { register: 178, wattsPerUnit: 10, meters },
  grid: { register: 169, wattsPerUnit: 10, meters },
  battery: {
    register: 190,
    wattsPerUnit: 1,
    meters,
    capacityKwh: 153.6,
    gridCharging: { startHour: 23, endHour: 7 },
  },
  soc: { register: 184, banks: [{ devices }] },
})

const minute = 60_000
const nineAM = Date.parse('2026-01-15T09:00:00-05:00')
const outageStart = 216

// The four views share one synthetic morning. Each time is in minutes after 9 AM.
// Daily energy is a fixture too, including the hours before the charts begin.
const scenes = {
  evening: {
    time: 600,
    reading: { solar: 0, home: 10_400, battery: 10_000, grid: 400, soc: 70 },
    energy: { solar: 140.2, home: 181.6, imported: 14.8, exported: 1.4 },
  },
  shortfall: {
    time: 600,
    reading: { solar: 0, home: 10_400, battery: 10_000, grid: 400, soc: 36 },
    energy: { solar: 128.8, home: 208.1, imported: 19.1, exported: 0.8 },
  },
  charge: {
    time: 210,
    reading: { solar: 36000, home: 5600, battery: -20300, grid: -10100, soc: 46 },
    energy: { solar: 61.2, home: 48.2, imported: 2.6, exported: 6.4 },
  },
  discharge: {
    time: 210,
    reading: { solar: 3700, home: 29800, battery: 19200, grid: 6900, soc: 16 },
    energy: { solar: 43.5, home: 72.7, imported: 8.2, exported: 1.4 },
  },
  holding: {
    time: 210,
    reading: { solar: 6200, home: 6200, battery: 0, grid: 0, soc: 78 },
    energy: { solar: 54.1, home: 54.4, imported: 2.5, exported: 2.2 },
  },
  full: {
    time: 210,
    reading: { solar: 18400, home: 6200, battery: 0, grid: -12200, soc: 100 },
    energy: { solar: 65.2, home: 49.1, imported: 1.2, exported: 9.2 },
  },
  reserve: {
    time: 210,
    reading: { solar: 2400, home: 6200, battery: 0, grid: 3800, soc: 20 },
    energy: { solar: 28.3, home: 61.5, imported: 14.3, exported: 0 },
  },
  normal: {
    time: 210,
    reading: { solar: 18_400, home: 6200, battery: -10_000, grid: -2200, soc: 78 },
    energy: { solar: 52.6, home: 57.4, imported: 2.6, exported: 1.4 },
  },
  dip: {
    time: 162,
    reading: { solar: 2700, home: 10_000, battery: 4000, grid: 3300, soc: 73 },
    energy: { solar: 39.3, home: 51.7, imported: 2.5, exported: 0.3 },
  },
  outage: {
    time: 225,
    reading: { solar: 3400, home: 7600, battery: 4200, grid: 0, soc: 79 },
    energy: { solar: 55.5, home: 59.2, imported: 2.6, exported: 1.5 },
  },
}

function sunlight(time: number) {
  const clear = 8.1 + 0.087 * time - 0.00016 * time ** 2
  const clouds = [
    // Minute, width of passing cloud, reduction in kW.
    [46, 5, 3.3],
    [51, 1.6, 3.8],
    [57, 1.5, 1],
    [88, 5.5, 7.4],
    [93, 2, 3.6],
    [98, 1, 1],
    [109, 2, 2.5],
    [121, 2, 2],
    [142, 3.5, 7.5],
    [149, 1.5, 3.8],
    [162, 4.6, 15.3],
    [170, 1.5, 2],
    [188, 3, 3.5],
    [210, 3, 0.7],
  ]

  let power = clear
  for (const [center, width, reduction] of clouds) {
    const distance = (time - center) / width
    power -= reduction * Math.exp(-distance * distance)
  }

  // Sustained cloud cover near the end of the outage scene.
  power -= 8 * (1 + Math.tanh((time - 218) / 2))

  return power + 0.25 * Math.sin(time / 3)
}

function consumption(time: number) {
  const base = 5.8 + 0.25 * Math.cos(time / 2)

  if (time < -8 || (time > 151 && time < 167)) return base + 4.5
  if (time > 2 && time < 10) return base + 1.3
  if (time > 34 && time < 43) return base + 1.5
  if (time > 66 && time < 79) return base + 4.5 + 2 * Math.exp(-(((time - 73) / 4) ** 2))
  if (time > 101 && time < 113) return base + 2.8
  if (time > 125 && time < 128) return base + 1.6
  if (time > 181 && time < 191) return base + 2.8
  if (time > 197 && time < 201) return base + 1.4
  if (time > 215) return base + 1.7

  return base
}

function morning(time: number): Values {
  const noise = Math.sin(time * 3) * 0.12 + Math.cos(time * 8) * 0.1
  const solar = Math.round(1000 * (sunlight(time) + noise))
  const home = Math.round(1000 * (consumption(time) - noise / 2))

  // The simulated battery buffers the load. Only the balance crosses the meter.
  const net = home - solar
  const battery = time >= outageStart ? net : Math.max(-10_000, Math.min(4000, net))
  const charge = 61 + 0.03 * time + 0.06 * Math.max(0, time - 40)
  const soc = charge + 0.13 * Math.sin(time / 3) - Math.exp(-(((time - 165) / 7) ** 2))

  return { solar, home, battery, grid: net - battery, soc }
}

// Continue the reference morning into a repeating sequence of synthetic
// days with different cloud cover, load cycles and overnight consumption.
function historyPoint(time: number): Values {
  if (time >= -20) return morning(time)

  const hours = time / 60 + 9
  const day = Math.floor(hours / 24)
  const local = hours - day * 24
  const sun = Math.max(0, Math.sin((Math.PI * (local - 7)) / 11))
  const clouds = 0.78 + 0.18 * Math.sin(day * 11) + 0.04 * Math.sin(hours * 3)
  const solar = Math.round((day === 0 ? 18_000 : 32_000) * sun * clouds)
  const evening = Math.exp(-(((local - 19) / 2.5) ** 2))
  const morningLoad = Math.exp(-(((local - 8) / 1.8) ** 2))
  const home = Math.round(
    4200 + 7000 * evening + 5600 * morningLoad + 800 * Math.sin(hours * 5),
  )

  const net = home - solar
  const battery = Math.max(-12_000, Math.min(net, 6500))
  const soc = Math.round(
    71 - 20 * Math.cos((Math.PI * (local - 6)) / 12) + 4 * Math.sin(hours / 8),
  )

  return { solar, home, battery, grid: net - battery, soc }
}

function atLimit(name: string, t: number, elapsed: number) {
  const values = historyPoint(t)
  if (name === 'holding') {
    values.soc = 78 - Math.sin(elapsed / 5) * 0.6
    values.battery = Math.round(180 * Math.sin((Math.PI * elapsed) / 10))
  } else {
    const amount = Math.max(0, elapsed - 12)
    const full = name === 'full'
    values.soc = full ? Math.max(60, 100 - amount / 6) : Math.min(60, 20 + amount / 10)
    const watts = full ? -10_200 : 6400
    values.battery = elapsed < 12 ? 0 : watts
    if (!full) values.solar = Math.round((values.solar ?? 0) * 0.13)
  }

  values.grid = (values.home ?? 0) - (values.solar ?? 0) - values.battery
  return values
}

// A ten-minute switch from supplying 12 kW to absorbing 10 kW.
// The short projection follows it sooner than the three-hour projection.
function mixedFlow(elapsed: number) {
  const battery = elapsed <= 10 ? -10000 : 12000
  const solar = Math.round(18400 - 60 * elapsed + 750 * Math.sin(elapsed / 7))
  const grid = elapsed <= 10 ? -2200 : 1200
  const discharged = (12 * Math.max(0, elapsed - 10)) / 60
  const charged = (10 * Math.min(10, elapsed)) / 60
  const soc = 78 + (discharged - charged) / 1.536

  return { solar, home: solar + battery + grid, battery, grid, soc }
}

function scenePoint(name: string, t: number) {
  const scene = scenes[name as keyof typeof scenes] ?? scenes.normal
  if (t === scene.time) return { ...scene.reading }

  const elapsed = scene.time - t
  // Only the first and last hourly buckets have these two values on a 30-day
  // chart. The measured grid zero distinguishes partial from total loss.
  if (name === 'sparse') {
    if (elapsed >= 30 * 24 * 60 - 60) return { ...scene.reading }

    return { ...scene.reading, solar: null, battery: null, grid: 0 }
  }

  if (name === 'interrupted' && elapsed >= 20 && elapsed <= 40) {
    return { solar: null, home: null, battery: null, grid: null, soc: null }
  }

  if (name === 'whole-percent') {
    return { ...scene.reading, soc: elapsed >= 29 ? 77 : 78 }
  }

  if ((name === 'evening' || name === 'shortfall') && elapsed <= 360) {
    const battery = Math.round(10000 + 2000 * Math.sin((elapsed * Math.PI) / 10))
    const solar = Math.round(12500 * Math.max(0, Math.min(1, (elapsed - 60) / 180)))
    const soc = Math.min(100, scene.reading.soc + elapsed / 9.216)
    return { solar, home: solar + battery + 400, battery, grid: 400, soc }
  }
  if (name === 'mixed' && elapsed <= 180) return mixedFlow(elapsed)
  if (name === 'full' || name === 'holding' || name === 'reserve') {
    return atLimit(name, t, elapsed)
  }

  if ((name !== 'charge' && name !== 'discharge') || t < 140) return historyPoint(t)

  const phase = Math.cos((scene.time - t) / 9)
  const charging = name === 'charge'
  const magnitude = (phase + 1) / 2
  const solar = Math.round(charging ? 9200 + 26800 * magnitude : 3700 + 18000 * (1 - magnitude))
  const home = Math.round(charging ? 5600 + 21800 * (1 - magnitude) : 4200 + 25600 * magnitude)
  const battery = Math.round(scene.reading.battery * phase)
  const soc = scene.reading.soc + (charging ? -1 : 1) * Math.sin((scene.time - t) / 9) * 4

  return { solar, home, battery, grid: home - solar - battery, soc }
}

export function fixtureObservation(at: number, name: string) {
  const second = Math.round(at / 1000) * 1000
  return { at: second, ...scenePoint(name, (second - nineAM) / minute) }
}

function daily(time: number, scene: string) {
  const points = []
  for (let t = -540; t <= time; t += 5) {
    const input = scenePoint(scene, t)
    const flow = t < -320 ? 1200 + 800 * Math.sin(t / 29) : (input.grid ?? 0)
    points.push({
      at: nineAM + t * minute,
      solar: input.solar,
      home: input.home,
      imported: Math.max(0, flow),
      exported: Math.max(0, -flow),
    })
  }
  return points
}

// Integrate the underlying fixture before reducing it to plot buckets.
function fixturePrediction(scene: string, range: RangeKey, soc: number, end: number) {
  const { windowMs } = rangeSpec(predictionRange(range))
  const energy = emptyBatteryBlock(end, windowMs)
  const step = 1000

  for (let at = end - windowMs; at <= end; at += step) {
    const values = scenePoint(scene, (at - nineAM) / minute)
    addBatterySample(energy, { at, ...values })
  }

  return predictBattery(site.battery, scene === 'failure' ? null : soc, energy, windowMs)
}

export function fixture(scene = 'normal', range: RangeKey = defaultRange): Snapshot {
  const { bucketCount, bucketMs } = rangeSpec(range)
  const failure = scene === 'failure'
  const outage = scene === 'outage'
  const { time, energy, reading } = scenes[scene as keyof typeof scenes] ?? scenes.normal
  const at = nineAM + time * minute
  const gridState = outage ? 'down' : 'up'
  const since = outage ? nineAM + outageStart * minute : null
  const history: Bucket[] = []

  for (let i = bucketCount; i > 0; i--) {
    const t = time - ((i - 1) * bucketMs) / minute
    const values = scenePoint(scene, t)
    history.push({ at: at - i * bucketMs, ...values, min: values, max: values })
  }

  const current: Reading = { at, ...reading, gridAt: at }
  const nextCharge = chargingWindow('America/New_York', site.battery.gridCharging)
  const prediction = fixturePrediction(scene, range, reading.soc, at)

  return {
    recentPower: recentPower([current]),
    prediction: compareWithWindow(prediction, current, nextCharge(at)),
    dailyPower: daily(time, scene),
    chartGapMs: site.chartGapMs,
    range,
    historyLoading: false,
    thresholds: site.thresholds,
    now: failure ? at + 2 * minute : at,
    timeZone: 'America/New_York',
    staleMs: 5000,
    reading: current,
    grid: {
      state: failure ? 'unknown' : gridState,
      since,
      lastDown: outage ? at : null,
      lastGood: at,
      unavailableSince: failure ? at : null,
      outages: since === null ? [] : [{ start: since, end: null }],
    },
    history,
    today: { ...energy, incomplete: false },
  }
}
