// Private CLI only. Match dates before comparing forecasts, including for timing.
import type { Outcome } from './dispatch'
import type { Settlement } from './evaluation'
import { sources, type Source } from './types.ts'

const rules = ['low', 'high'] as const

function table(header: string[], rows: string[][]) {
  const widths = header.map((name, i) =>
    Math.max(name.length, ...rows.map((row) => row[i].length)),
  )
  return [header, ...rows]
    .map((row) =>
      row.map((v, i) => (i === 0 ? v.padEnd(widths[i]) : v.padStart(widths[i]))).join('  '),
    )
    .join('\n')
}

function sum(values: number[]) {
  return values.reduce((a, b) => a + b, 0)
}

function mean(values: number[]) {
  return sum(values) / values.length
}

function signed(value: number) {
  return (value >= 0 ? '+' : '') + value.toFixed(2)
}

function scored(day: Settlement, source: Source) {
  const score = day.weather?.[source]
  if (!score?.solar || !score.home || !score.low || !score.high) {
    throw new Error('Incomplete score for ' + source + ' on ' + day.day)
  }
  return { solar: score.solar, home: score.home, low: score.low, high: score.high }
}

function accuracy(source: Source, days: Settlement[], timed: Settlement[]) {
  function errors(key: 'solar' | 'home') {
    const channel = days.map((d) => scored(d, source)[key])
    return [
      mean(channel.map((c) => Math.abs(c.error))).toFixed(2),
      signed(mean(channel.map((c) => c.error))),
      mean(channel.map((c) => c.mae_kw)).toFixed(2),
    ]
  }
  const timing = timed.map((d) => Math.abs(scored(d, source).solar.timing_min!))
  return [
    source,
    ...errors('solar'),
    timing.length ? mean(timing).toFixed(1) : 'n/a',
    String(timing.length),
    ...errors('home'),
  ]
}

function ledger(days: Settlement[], providers: Source[]) {
  type Row = Omit<Outcome, 'target'> & { penalty?: number }
  function totals(name: string, rows: Row[]) {
    const total = (key: keyof Omit<Row, 'penalty'>) => sum(rows.map((row) => row[key]))
    return [
      name,
      total('charges').toFixed(2),
      signed(total('inventory')),
      total('cost').toFixed(2),
      rows[0].penalty === undefined ? 'n/a' : sum(rows.map((row) => row.penalty!)).toFixed(2),
      total('imports').toFixed(1),
      total('exports').toFixed(1),
      total('below30_h').toFixed(2),
    ]
  }

  const measured = days.map((day) => day.measured!)
  const rows = [totals('Measured', measured)]
  if (days.every((d) => d.manual)) {
    const manual = days.map((day) => day.manual!)
    rows.push(totals('Manual sim', manual))
  }
  for (const source of providers) {
    const forecasts = days.map((d) => scored(d, source))
    for (const rule of rules) {
      const outcomes = forecasts.map((f) => f[rule])
      rows.push(totals(source + ' ' + rule, outcomes))
    }
  }
  return table(
    ['Totals', 'Charges', 'Inventory', 'Cost', 'Penalty', 'Imports', 'Exports', '<30% h'],
    rows,
  )
}

function differences(days: Settlement[], manual: Settlement[]) {
  const rows = []
  for (const ref of ['IFS', 'HRRR', 'Manual sim'] as const) {
    const matched = ref === 'Manual sim' ? manual : days
    if (!matched.length) continue
    const row = [ref, String(matched.length)]
    for (const rule of rules) {
      let cost = 0
      let hours = 0
      for (const d of matched) {
        const rrfs = scored(d, 'RRFS')[rule]
        const other = ref === 'Manual sim' ? d.manual! : scored(d, ref)[rule]
        cost += rrfs.cost - other.cost
        hours += rrfs.below30_h - other.below30_h
      }
      row.push(signed(cost), signed(hours))
    }
    rows.push(row)
  }
  return table(['Reference', 'Days', 'Low USD', 'Low h', 'High USD', 'High h'], rows)
}

function panel(label: string, days: Settlement[], providers: Source[]) {
  const manual = days.filter((d) => d.manual)
  const lines = [
    `\n${label} | matched days ${days.length} | stable manual targets ${manual.length}`,
  ]
  if (!days.length) return lines

  // If even one centroid is undefined, omit this date from all timing errors.
  const timed = days.filter((d) =>
    providers.every((s) => scored(d, s).solar.timing_min != null),
  )
  lines.push(
    table(
      ['Daily', 'PV MAE', 'PV bias', 'PV kW', 'PV min', 'n', 'Load MAE', 'Bias', 'Load kW'],
      providers.map((s) => accuracy(s, days, timed)),
    ),
  )
  lines.push(ledger(days, providers))
  if (manual.length && manual.length < days.length) {
    lines.push(`Stable manual subset only (n=${manual.length})`, ledger(manual, providers))
  }
  if (providers.includes('RRFS')) {
    lines.push(
      'RRFS minus reference, positive values mean more cost or more hours below 30%',
      differences(days, manual),
    )
  }
  return lines
}

export function summarize(records: Settlement[]) {
  if (new Set(records.map((d) => d.day)).size !== records.length) {
    throw new Error('Expected one evaluation per delivery date')
  }
  const complete = records.filter((d) => d.status === 'complete')
  const count = (status: string) => records.filter((d) => d.status === status).length
  const rows = sources.map((s) => {
    const ready = complete.filter((d) => d.weather?.[s]?.status === 'ready').length
    const provisional = complete.filter((d) => d.weather?.[s]?.status === 'provisional').length
    return [
      s,
      String(ready),
      String(provisional),
      String(complete.length - ready - provisional),
    ]
  })
  const lines = [
    `Delivery days ${records.length} | complete ${complete.length} | missed ${count('missed')} | invalid ${count('invalid')}`,
    `Partly cloudy PV proxy on ${complete.filter((d) => d.partly_cloudy).length} complete days`,
    'Coverage on complete days (provisional includes warm-up and fallbacks)',
    table(['Source', 'Ready', 'Provisional', 'Missing'], rows),
  ]
  if (complete.some((d) => d.provisional_rates)) {
    lines.push('Provisional pricing includes extrapolated Overnight Advantage rates.')
  }
  lines.push(
    'Only ready forecasts enter comparisons. A is the seven-day baseline.',
    'Energy MAE and bias in kWh, profile MAE in kW, absolute PV timing error in minutes.',
    'Costs in USD include inventory. Penalty is simulated excess over one-day hindsight.',
    'Imports and exports in kWh. All rows except Measured are simulations.',
  )

  const paired = (providers: Source[]) =>
    complete.filter((d) => providers.every((s) => d.weather?.[s]?.status === 'ready'))
  const ready = paired(sources)
  lines.push(...panel('All providers', ready, sources))
  const cloudy = ready.filter((d) => d.partly_cloudy)
  lines.push(...panel('All providers, partly cloudy', cloudy, sources))
  if (!ready.length) {
    const other = sources.filter((s) => s !== 'RRFS')
    const historical = paired(other)
    if (historical.length) lines.push(...panel('A, IFS, HRRR only', historical, other))
  }
  return lines.join('\n')
}
