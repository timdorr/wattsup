import { addDays, clock, minute } from './clock.ts'

const capacity = 153.6
const reserve = 20
const packIn = 0.93
const packOut = 0.99
const gridToDc = 0.948
const pvToAc = 0.99
const dcToAc = 0.978
const hours = 1 / 12
const unit = capacity / 100

// The study measured an extra 3 kWh of DC input across the last two SOC points.
const bulkSlope = unit / packIn
const topSlope = bulkSlope + 1.5

export interface Outcome {
  target: number
  charges: number
  inventory: number
  cost: number
  imports: number
  exports: number
  min_soc: number
  below30_h: number
  end_soc: number
}

interface Trace {
  soc: number[]
  imported: number[]
  exported: number[]
  charge: number[]
  discharge: number[]
}

// Overnight Advantage marginal rates per imported kWh, including seasonal
// fuel, riders and taxes. Only summer weekdays excluding observed holidays peak.
function rates(day: string) {
  if (day < '2025-01-01') throw new Error('No pricing before 2025')
  const month = Number(day.slice(5, 7))
  const date = Number(day.slice(8))
  const weekday = new Date(day).getUTCDay()
  const summer = month >= 6 && month <= 9
  const julyFourth =
    month === 7 &&
    (date === 4 || (date === 3 && weekday === 5) || (date === 5 && weekday === 1))
  const laborDay = month === 9 && date <= 7 && weekday === 1
  const peak = summer && weekday > 0 && weekday < 6 && !julyFourth && !laborDay
  const old = day < '2026-06-01'
  const summerFuel = old ? 0.045876 : 0.038069
  const winterFuel = old ? 0.042859 : 0.038561
  const fuel = summer ? summerFuel : winterFuel
  const riders = old ? 1 + 0.132343 + 0.012165 : 1 + 0.130205 + 0.011969
  const price = (energy: number) => (energy * riders + fuel) * (1.030843 * 1.0775)
  const off = price(old ? 0.101676 : 0.103598)

  return {
    night: price(old ? 0.021859 : 0.022272),
    peak: peak ? price(old ? 0.297868 : 0.303495) : off,
    off,
  }
}

export function prices(start: number) {
  const { day, slots } = clock(start)
  const evening = rates(addDays(day, -1)).night
  const current = rates(day)
  return slots.map((slot) => {
    if (slot >= 23 * 12) return evening
    if (slot < 7 * 12) return current.night
    return slot >= 14 * 12 && slot < 19 * 12 ? current.peak : current.off
  })
}

// Settle against a common starting SOC using the following overnight
// window. It can cross a tariff boundary and last seven, eight or nine hours.
function replacement(start: number) {
  const { end } = clock(start)
  const { day, slots } = clock(end)
  const duration = slots.indexOf(7 * 12) / 12
  const evening = rates(addDays(day, -1)).night
  return (evening + (duration - 1) * rates(day).night) / duration
}

function equivalent(startSoc: number, endSoc: number) {
  return ((startSoc - endSoc) * capacity) / 100 / (packIn * gridToDc)
}

export function inventory(startSoc: number, endSoc: number, start: number) {
  return equivalent(startSoc, endSoc) * replacement(start)
}

function scenario(
  start: number,
  solar: number[],
  home: number[],
  startSoc: number,
  gridKW: number,
  from = start,
) {
  const offset = (from - start) / (5 * minute)
  const slots = clock(start).slots.slice(offset)
  for (const energy of [solar, home]) {
    if (energy.length !== slots.length) throw new Error('Incomplete delivery day')
    for (const value of energy) {
      if (!Number.isFinite(value) || value < 0) throw new Error('Invalid five-minute energy')
    }
  }
  if (
    !Number.isFinite(startSoc) ||
    startSoc < reserve ||
    startSoc > 100 ||
    !Number.isFinite(gridKW) ||
    gridKW <= 0
  ) {
    throw new Error('Invalid starting SOC or charge limit')
  }

  const rate = prices(start).slice(offset)
  const settlement = replacement(start)
  return function simulate(target: number, trace?: Trace): Outcome {
    let soc = startSoc
    let minimum = soc
    let below = 0
    let charges = 0
    let imports = 0
    let exports = 0

    for (let i = 0; i < slots.length; i++) {
      const night = slots[i] >= 23 * 12 || slots[i] < 7 * 12
      const load = home[i] + (night ? 0.15 : 0.065) * hours
      const balance = load - solar[i] * pvToAc
      const bulk = Math.max(0, 98 - soc)
      const room = bulk * bulkSlope + (100 - Math.max(98, soc)) * topSlope
      const limit = Math.min(36 * hours, room)

      // Residual imports persist while the pack can accept more solar.
      const residual = 0.13 * hours + 0.0074 * home[i] + 0.0042 * solar[i]
      const support = Math.min(load, residual, Math.max(0, balance + limit * pvToAc))
      const surplus = Math.max(0, support - balance)
      const demand = Math.max(0, balance - support)
      const pvCharge = Math.min(surplus / pvToAc, limit)
      const sold = Math.max(0, surplus - pvCharge * pvToAc)

      // A lower target permits discharge to serve the house, never to sell to the grid.
      const available = Math.max(0, soc - (night ? target : reserve)) * unit * packOut
      const discharge = Math.min(available, 42 * hours, demand / dcToAc)
      let gridCharge = 0
      if (night) {
        const wanted =
          Math.min(bulk, Math.max(0, target - soc)) * bulkSlope +
          Math.max(0, target - Math.max(soc, 98)) * topSlope
        gridCharge = Math.min(gridKW * hours, Math.max(0, Math.min(wanted, limit) - pvCharge))
      }
      const charge = pvCharge + gridCharge
      const delta =
        Math.min(charge, bulk * bulkSlope) / bulkSlope +
        Math.max(0, charge - bulk * bulkSlope) / topSlope -
        discharge / (packOut * unit)

      // Maintenance consumes energy at the plateau without adding stored charge.
      if (
        night &&
        Math.abs(soc - target) < 1e-8 &&
        charge === 0 &&
        discharge === 0 &&
        sold === 0
      ) {
        gridCharge = Math.min(0.13, gridKW) * hours
      }
      const bought = support + Math.max(0, demand - discharge * dcToAc + gridCharge / gridToDc)
      soc = Math.min(100, Math.max(reserve, soc + delta))
      minimum = Math.min(minimum, soc)
      if (soc < 30) below++
      imports += bought
      exports += sold
      charges += bought * rate[i]

      if (trace) {
        trace.soc.push(soc)
        trace.imported.push(bought)
        trace.exported.push(sold)
        trace.charge.push(pvCharge + gridCharge)
        trace.discharge.push(discharge)
      }
    }

    const inventory = equivalent(startSoc, soc) * settlement
    return {
      target,
      charges,
      inventory,
      cost: charges + inventory,
      imports,
      exports,
      min_soc: minimum,
      below30_h: below * hours,
      end_soc: soc,
    }
  }
}

// Advance only the remaining bins to the next decision. Before 07:00,
// hold the observed SOC as the floor without reading the operator's target.
export function toEvening(
  start: number,
  from: number,
  solar: number[],
  home: number[],
  soc: number,
) {
  if (from < start || from > clock(start).end || (from - start) % (5 * minute) !== 0)
    throw new Error('Invalid preview interval')
  return scenario(start, solar, home, soc, 19, from)(soc).end_soc
}

export function trajectory(
  start: number,
  solar: number[],
  home: number[],
  startSoc: number,
  target: number,
  gridKW = 19,
) {
  if (!Number.isInteger(target) || target < reserve || target > 100) {
    throw new Error('Invalid SOC target')
  }
  const trace: Trace = { soc: [], imported: [], exported: [], charge: [], discharge: [] }
  scenario(start, solar, home, startSoc, gridKW)(target, trace)
  return trace
}

export function evaluate(
  start: number,
  solar: number[],
  home: number[],
  startSoc: number,
  gridKW = 19,
) {
  const simulate = scenario(start, solar, home, startSoc, gridKW)
  const options = Array.from({ length: 101 - reserve }, (_, i) => simulate(reserve + i))
  const best = Math.min(...options.map((option) => option.cost))
  const ties = options.filter((option) => option.cost <= best + 1e-9)
  return {
    tariff: 'Overnight Advantage TOU-OA-14/15, seasonal FCR-26/27',
    provisional_rates: addDays(clock(start).day, 1) >= '2026-12-01',
    low: ties[0].target,
    high: ties[ties.length - 1].target,
    options,
  }
}
