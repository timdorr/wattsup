import { absoluteAirmass, alt2pres, relativeAirmass } from 'pvkit-js/atmosphere'
import { ineichen } from 'pvkit-js/clearsky/ineichen'
import { erbs } from 'pvkit-js/decomposition/erbs'
import { extraRadiation, totalIrradiance } from 'pvkit-js/irradiance'
import { spa } from 'pvkit-js/solarposition/spa'

import type { Measured } from './telemetry'
import type { Weather } from './weather'

export interface Site {
  id: string
  latitude: number
  longitude: number
  altitude: number
  turbidity: number[]
  dc_kw: number
  tilt: number
  azimuth: number
}

const stepMs = 300_000
const rad = Math.PI / 180
const columns = 9

// Monthly Linke values refer to month centers. Interpolate by UTC day of year,
// including December/January rollover and the extra day in leap years.
function turbidity(at: number, monthly: number[]) {
  const date = new Date(at)
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  const day = Date.UTC(year, month, date.getUTCDate() + 1)

  function center(m: number) {
    return (Date.UTC(year, m, 1) + Date.UTC(year, m + 1, 1)) / 2
  }

  const left = day < center(month) ? month - 1 : month
  const fraction = (day - center(left)) / (center(left + 1) - center(left))
  const first = monthly[(left + 12) % 12]
  return first + fraction * (monthly[(left + 1) % 12] - first)
}

function geometry(timeMs: number, site: Site, pressure: number) {
  const { latitude, longitude, altitude } = site
  const { apparentZenith, azimuth } = spa({ timeMs, latitude, longitude, altitude, pressure })
  const airmassRelative = relativeAirmass({ solarZenith: apparentZenith })
  const sky = ineichen({
    apparentZenith,
    airmassAbsolute: absoluteAirmass({ airmassRelative, pressure }),
    linkeTurbidity: turbidity(timeMs, site.turbidity),
    altitude,
    dniExtra: extraRadiation({ timeMs }),
  })
  return { timeMs, zenith: apparentZenith, azimuth, ...sky }
}

// Each hour-ending radiation value is a mean W/m². Rescale the twelve
// clear-sky samples to preserve the forecast integral, even at sunrise.
function distribute(mean: number | null, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0)
  return weights.map((value) => {
    if (mean == null) return null
    return sum > 0 ? (mean * value * weights.length) / sum : mean
  })
}

interface SolarBasis {
  physical: number[]
  terms: number[][]
  clear: number[]
  capacity: number
  erbs: boolean
}

export function basis(start: number, site: Site, weather: Weather): SolarBasis {
  const pressure = alt2pres({ altitude: site.altitude })
  const capacity = site.dc_kw
  const output: SolarBasis = { physical: [], terms: [], clear: [], capacity, erbs: false }

  for (let h = 0; h < weather.ghi.length - 1; h++) {
    const sky = Array.from({ length: 12 }, (_, i) =>
      geometry(start + (h * 12 + i + 0.5) * stepMs, site, pressure),
    )
    const global = distribute(
      weather.ghi[h + 1],
      sky.map((p) => p.ghi),
    )
    const direct = distribute(
      weather.dni[h + 1],
      sky.map((p) => p.dni),
    )
    const diffuse = distribute(
      weather.dhi[h + 1],
      sky.map((p) => p.dhi),
    )

    for (const [i, sun] of sky.entries()) {
      const { zenith, timeMs } = sun
      const ghi = global[i]!
      let dni = direct[i]
      let dhi = diffuse[i]
      if (dni == null || dhi == null) {
        const estimate = erbs({ ghi, solarZenith: zenith, timeMs })
        dni ??= estimate.dni
        dhi ??= estimate.dhi
        output.erbs = true
      }

      // Cloud and temperature are instantaneous. Use the bin midpoint.
      const interpolate = (values: number[]) =>
        values[h] + ((i + 0.5) / 12) * (values[h + 1] - values[h])
      const cloud = interpolate(weather.cloud) / 100
      const temperature = interpolate(weather.temp)
      const poa =
        zenith >= 90
          ? 0
          : totalIrradiance({
              solarZenith: zenith,
              solarAzimuth: sun.azimuth,
              surfaceTilt: site.tilt,
              surfaceAzimuth: site.azimuth,
              albedo: 0.2,
              ghi,
              dni,
              dhi,
            }).poaGlobal

      const cell = temperature + 0.03 * poa
      const dc = ((capacity * poa) / 1000) * (1 - 0.0024 * (cell - 25)) * 0.92
      const kw = Math.max(0, Math.min(capacity, dc))
      const sine = Math.sin(sun.azimuth * rad)
      const altitude = Math.max(0, Math.cos(zenith * rad))
      const clear = (sun.ghi * capacity) / 1000
      output.physical.push(kw)
      output.clear.push(sun.ghi)
      output.terms.push([
        kw,
        kw * sine,
        kw * sine ** 2,
        kw * altitude,
        kw * cloud,
        (kw * (temperature - 20)) / 20,
        clear,
        clear * sine,
        clear * cloud,
      ])
    }
  }
  return output
}

export interface SolarStats {
  matrix: number[][]
  daylightBins: number
}

// Augmented normal equations for a ridge fit to the physical residual.
// Each prior day contributes nine rows, independent of future forecasts.
function emptyMatrix() {
  return Array.from({ length: columns }, () => Array<number>(columns + 1).fill(0))
}

export function train(s: SolarBasis, actual: Measured): SolarStats {
  const matrix = emptyMatrix()
  let daylightBins = 0
  for (const [i, x] of s.terms.entries()) {
    const observed = actual.solar[i] * 12
    if (
      s.clear[i] <= 10 ||
      (actual.soc[i] >= 98 && actual.peak_export[i] >= 20) ||
      (observed >= 35 && observed >= 0.95 * actual.peak_pv[i])
    )
      continue
    daylightBins++
    for (let row = 0; row < columns; row++) {
      for (let col = 0; col < columns; col++) matrix[row][col] += x[row] * x[col]
      matrix[row][columns] += x[row] * (observed - s.physical[i])
    }
  }
  return { matrix, daylightBins }
}

function fit(prior: SolarStats[], count: number) {
  const matrix = emptyMatrix()
  for (let row = 0; row < columns; row++) {
    for (const day of prior) {
      for (let col = 0; col <= columns; col++) matrix[row][col] += day.matrix[row][col]
    }
    matrix[row][row] += count
  }

  // The diagonal penalty makes the system positive definite.
  for (let i = 0; i < columns; i++) {
    const pivot = matrix[i][i]
    for (let j = i; j <= columns; j++) matrix[i][j] /= pivot
    for (let row = 0; row < columns; row++) {
      if (row === i) continue
      const factor = matrix[row][i]
      for (let j = i; j <= columns; j++) matrix[row][j] -= factor * matrix[i][j]
    }
  }
  return matrix.map((row) => row[columns])
}

export function predict(s: SolarBasis, prior: SolarStats[], baseline: number[]) {
  const daylightBins = prior.reduce((n, d) => n + d.daylightBins, 0)
  const coefficients = prior.length >= 7 && daylightBins >= 72 ? fit(prior, daylightBins) : null
  if (!coefficients) {
    const raw = s.physical.map((kw) => kw / 12)
    const total = raw.reduce((a, b) => a + b, 0)
    const scale = total > 0 ? Math.min(1, baseline.reduce((a, b) => a + b, 0) / total) : 1
    return { solar: raw.map((v) => v * scale), coefficients, daylightBins, erbs: s.erbs }
  }
  const solar = s.terms.map((x, i) => {
    const kw = s.physical[i] + x.reduce((sum, value, j) => sum + value * coefficients[j], 0)
    const limit = s.capacity * Math.min(1, (2 * s.clear[i]) / 1000)
    return Math.min(limit, Math.max(0, kw)) / 12
  })
  return { solar, coefficients, daylightBins, erbs: s.erbs }
}
