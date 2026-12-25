import { powerColor, type Thresholds } from '../../thresholds'

export function batteryGradient(thresholds: Thresholds, y: (watts: number) => number) {
  const [discharging, heavyDischarge] = thresholds.dischargingW
  const [charging, heavyCharge] = thresholds.chargingW

  // The scale may clip either end. Keep the gradient endpoints at the real
  // thresholds even outside the viewBox so the same watts always match.
  const y1 = y(heavyDischarge)
  const y2 = y(-heavyCharge)
  const levels = [
    heavyDischarge,
    discharging,
    discharging / 4,
    0,
    -charging / 4,
    -charging,
    -heavyCharge,
  ]

  const stops = levels.map((watts) => ({
    offset: (y(watts) - y1) / (y2 - y1),
    color: powerColor('Battery', watts, thresholds),
  }))

  return { y1, y2, stops }
}
