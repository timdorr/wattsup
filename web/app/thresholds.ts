// Display preferences only. The sampler and incident evaluator use the measured values.
export interface Thresholds {
  solarW: [number, number, number, number]
  homeW: [number, number, number]
  chargingW: [number, number]
  dischargingW: [number, number]
  importingW: [number, number, number]
  exportingW: [number, number]
  socPct: [number, number]
}

export const defaultThresholds: Thresholds = {
  solarW: [5_000, 10_000, 20_000, 30_000],
  homeW: [10_000, 17_500, 25_000],
  chargingW: [5_000, 15_000],
  dischargingW: [5_000, 15_000],
  importingW: [7_500, 15_000, 25_000],
  exportingW: [7_500, 15_000],
  socPct: [20, 50],
}

const neutral = 'text-reading-neutral'
const orange = 'text-reading-orange'
const yellow = 'text-reading-yellow'
const lime = 'text-reading-lime'
const green = 'text-reading-green'
const cyan = 'text-reading-cyan'
const red = 'text-reading-red'
const mint = 'text-reading-mint'
const lemon = 'text-reading-lemon'

function color(value: number, limits: number[], bands: string[]) {
  // Each threshold is the first value in the next band.
  for (const [index, limit] of limits.entries()) {
    if (value < limit) return bands[index]
  }

  return bands[limits.length]
}

export function powerColor(
  channel: 'Solar' | 'Home' | 'Battery' | 'Grid',
  watts: number | null,
  thresholds = defaultThresholds,
) {
  if (watts === null || !Number.isFinite(watts)) return neutral
  if (watts === 0 && channel !== 'Home') return neutral

  switch (channel) {
    case 'Solar':
      return color(watts, thresholds.solarW, [orange, yellow, lime, green, cyan])
    case 'Home':
      return color(watts, thresholds.homeW, [green, yellow, orange, red])
    case 'Battery':
      if (watts < 0) return color(-watts, thresholds.chargingW, [mint, green, cyan])
      return color(watts, thresholds.dischargingW, [yellow, orange, red])
    case 'Grid':
      if (watts < 0) return color(-watts, thresholds.exportingW, [mint, green, cyan])
      return color(watts, thresholds.importingW, [lemon, yellow, orange, red])
  }
}

export function chargeColor(soc: number | null, thresholds = defaultThresholds) {
  if (soc === null || !Number.isFinite(soc)) return neutral

  return color(soc, thresholds.socPct, [red, yellow, green])
}
