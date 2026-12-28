type Band = [below: number, color: string]

const neutral = 'text-reading-neutral'

const solar: Band[] = [
  [5_000, 'text-reading-orange'],
  [10_000, 'text-reading-yellow'],
  [20_000, 'text-reading-lime'],
  [30_000, 'text-reading-green'],
  [Infinity, 'text-reading-cyan'],
]

const home: Band[] = [
  [10_000, 'text-reading-green'],
  [17_500, 'text-reading-yellow'],
  [25_000, 'text-reading-orange'],
  [Infinity, 'text-reading-red'],
]

const discharging: Band[] = [
  [5_000, 'text-reading-yellow'],
  [15_000, 'text-reading-orange'],
  [Infinity, 'text-reading-red'],
]

const charging: Band[] = [
  [5_000, 'text-reading-mint'],
  [15_000, 'text-reading-green'],
  [Infinity, 'text-reading-cyan'],
]

const importing: Band[] = [
  [7_500, 'text-reading-lemon'],
  [15_000, 'text-reading-yellow'],
  [25_000, 'text-reading-orange'],
  [Infinity, 'text-reading-red'],
]

const exporting: Band[] = [
  [7_500, 'text-reading-mint'],
  [15_000, 'text-reading-green'],
  [Infinity, 'text-reading-cyan'],
]

const level: Band[] = [
  [20, 'text-reading-red'],
  [50, 'text-reading-yellow'],
  [Infinity, 'text-reading-green'],
]

function color(value: number, bands: Band[]) {
  return bands.find(([below]) => value < below)?.[1] ?? neutral
}

export function powerColor(channel: 'solar' | 'home' | 'battery' | 'grid', watts: number) {
  if (channel === 'home') return color(watts, home)
  if (watts === 0) return neutral
  if (channel === 'solar') return color(watts, solar)
  if (channel === 'battery') return color(Math.abs(watts), watts > 0 ? discharging : charging)
  return color(Math.abs(watts), watts > 0 ? importing : exporting)
}

export function chargeColor(soc: number) {
  return color(soc, level)
}

// Watts at which the battery line changes color, from heavy discharge to heavy charge.
export const batteryStops = [15_000, 5_000, 1_250, 0, -1_250, -5_000, -15_000]
