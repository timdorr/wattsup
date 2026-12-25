import type { Bucket, Snapshot, Values } from '../model.ts'
import { defaultRange, rangeSpec, type RangeKey } from '../ranges.ts'
import { defaultThresholds } from '../thresholds.ts'

const minute = 60_000
const nineAM = Date.parse('2026-01-15T09:00:00-05:00')
const outageStart = 216

// The four views share one synthetic morning. Each time is in minutes after 9 AM.
// Daily energy is a fixture too, including the hours before the charts begin.
const scenes = {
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

export function demo(scenario = 'normal', range: RangeKey = defaultRange): Snapshot {
  const { bucketCount, bucketMs } = rangeSpec(range)
  const failure = scenario === 'failure'
  const outage = scenario === 'outage'
  const key = scenario === 'dip' || scenario === 'outage' ? scenario : 'normal'
  const { time, reading, energy } = scenes[key]

  const at = nineAM + time * minute
  const utility = outage ? 'down' : 'up'
  const since = outage ? nineAM + outageStart * minute : null
  const history: Bucket[] = []

  for (let i = bucketCount; i > 0; i--) {
    const values = i === 1 ? reading : historyPoint(time - ((i - 1) * bucketMs) / minute)
    history.push({ at: at - i * bucketMs, ...values, min: values, max: values })
  }

  return {
    demo: true,
    range,
    historyLoading: false,
    thresholds: defaultThresholds,
    now: failure ? at + 2 * minute : at,
    timeZone: 'America/New_York',
    staleMs: 5000,
    reading: { at, ...reading, utility, backup: outage },
    grid: {
      state: failure ? 'unknown' : utility,
      backup: outage,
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
