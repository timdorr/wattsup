import { useState, type KeyboardEvent } from 'react'

import { Icon } from '../dashboard/icons'

import type { HistoryDay, Metrics, Model } from './types'

const fields = {
  solar: ['Solar generation', 'text-solar', 'solar'],
  home: ['Home usage', 'text-home', 'home'],
  target: ['Overnight target', 'text-battery', 'target'],
  minimum: ['Minimum charge', 'text-grid', 'battery'],
} as const

type Metric = keyof Metrics
const manualTarget = 'Recorded or estimated target'
const energy = ['solar', 'home'] as const
const battery = ['target', 'minimum'] as const
const striped =
  'border border-current bg-[repeating-linear-gradient(-45deg,currentColor_0_1.5px,transparent_1.5px_5px)]'
const date = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' })

function label(day: string) {
  return date.format(Date.parse(day))
}

function values(row: HistoryDay, model: Model, field: Metric) {
  return [row.forecasts[model]?.[field], row.measured?.[field]]
}

function describe(field: Metric, pair: (number | undefined | null)[]) {
  const unit = field === 'target' || field === 'minimum' ? '%' : ' kWh'
  const names = field === 'target' ? ['Suggested', manualTarget] : ['Forecast', 'Measured']
  return pair
    .map((v, i) => `${names[i]} ${v == null ? 'unavailable' : Math.round(v) + unit}`)
    .join(', ')
}

const switcher =
  'grid h-40 w-228 grid-cols-2 rounded-[.575em] border border-line bg-surface p-3 narrow:h-36 narrow:w-full'

function option(label: string, active: boolean, onClick: () => void) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className="cursor-pointer rounded-[.38em] text-[.94em] text-muted hover:text-ink aria-pressed:bg-[#2c3846] aria-pressed:font-bold aria-pressed:text-ink narrow:text-[.79em]"
    >
      {label}
    </button>
  )
}

function move(event: KeyboardEvent<HTMLButtonElement>, i: number, n: number) {
  const step = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: n - 1 }[event.key]
  if (step === undefined) return
  event.preventDefault()
  const buttons = event.currentTarget.parentElement!.querySelectorAll('button')
  buttons[Math.max(0, Math.min(n - 1, step))]?.focus()
}

interface ChartProps {
  field: Metric
  days: HistoryDay[]
  model: Model
  selected: string | null
  select: (date: string | null) => void
  hover: (date: string | null) => void
}

function Bar({
  value,
  maximum,
  compact,
  forecast,
}: {
  value: number | null | undefined
  maximum: number
  compact: boolean
  forecast?: boolean
}) {
  const fill = forecast ? striped : 'bg-current'
  const size = compact ? 'w-[36%]' : 'w-[32%] rounded-t-[2px]'
  return (
    <span
      style={value == null ? undefined : { height: `${(value * 100) / maximum}%` }}
      className={`relative ${size} ${value == null ? '' : fill}`}
    >
      {!compact && (
        <span
          className={`absolute bottom-full left-1/2 mb-6 -translate-x-1/2 font-number text-[.9375em] font-bold tracking-tight narrow:mb-4 narrow:text-[.64em] ${forecast || value == null ? 'text-muted' : ''}`}
        >
          {value == null ? '—' : Math.round(value)}
        </span>
      )}
    </span>
  )
}

function dayLabel(day: string, compact: boolean, first: boolean) {
  const number = Number(day.slice(-2))
  if (!compact) return `${weekday.format(Date.parse(day))} ${number}`
  return first ? label(day) : number
}

// A partial day can establish the minimum only if the bank reached reserve.
function reachedReserve(day: HistoryDay) {
  return day.interpolated && day.measured?.minimum === 20
}

function note(row: HistoryDay, model: Model, battery: boolean) {
  if (row.interpolated && !battery) return 'Includes interpolated energy'
  if (reachedReserve(row)) return 'Observed at the 20% reserve'
  if (row.incomplete)
    return !battery || row.measured?.minimum == null
      ? 'Incomplete telemetry'
      : 'Incomplete telemetry · observed low only'
  if (!row.forecasts[model]) return 'No forecast recorded'
  if (!row.measured) return 'Measurements unavailable'
  return ''
}

interface DayProps extends ChartProps {
  index: number
  maximum: number
  pair: ReturnType<typeof values>
}

function DayBars(props: DayProps) {
  const { days, index, model, field, pair, maximum, selected, select, hover } = props
  const row = days[index]
  const day = row.date
  const [name, color] = fields[field]
  const compact = days.length > 7
  const last = index === days.length - 1
  const focus = selected ?? days.at(-1)?.date
  const align =
    compact && !index ? 'left-0' : compact && last ? 'right-0' : 'left-1/2 -translate-x-1/2'
  const description = [
    label(day),
    name,
    describe(field, pair),
    note(row, model, field === 'target' || field === 'minimum'),
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <button
      type="button"
      aria-label={description}
      aria-pressed={selected === day}
      tabIndex={day === focus ? 0 : -1}
      onClick={() => select(day)}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') hover(day)
      }}
      onFocus={(event) => {
        if (event.currentTarget.matches(':focus-visible')) hover(day)
      }}
      onBlur={() => hover(null)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') select(null)
        else move(event, index, days.length)
      }}
      className={`relative flex min-w-0 flex-1 cursor-pointer items-end justify-center ${color}
        ${compact ? 'gap-[10%]' : 'gap-[6%]'}
        aria-pressed:before:absolute aria-pressed:before:inset-x-0 aria-pressed:before:-top-11
        aria-pressed:before:-bottom-31 aria-pressed:before:rounded-[.35em] aria-pressed:before:bg-white/10`}
    >
      <Bar value={pair[0]} maximum={maximum} compact={compact} forecast />
      <Bar value={pair[1]} maximum={maximum} compact={compact} />
      {(!compact || index % 5 === 0 || last) && (
        <span
          className={`absolute top-full mt-12 whitespace-nowrap text-[.875em] narrow:mt-9 narrow:text-[.7em]
          ${selected === day ? 'font-bold text-ink' : 'text-muted'} ${align}`}
        >
          {dayLabel(day, compact, index === 0)}
        </span>
      )}
    </button>
  )
}

function Bars(props: ChartProps) {
  const { field, days, model, hover } = props
  const [name, color, icon] = fields[field]
  const rows = days.map((d) => values(d, model, field))
  const paired = rows.flatMap(([forecast, measured], i) => {
    if (
      forecast == null ||
      measured == null ||
      (field === 'minimum' && days[i].incomplete && !reachedReserve(days[i]))
    )
      return []
    return [Math.abs(forecast - measured)]
  })
  const mean = paired.length ? paired.reduce((a, b) => a + b, 0) / paired.length : null
  const percent = field === 'target' || field === 'minimum'
  const compact = days.length > 7
  const peak = Math.max(...rows.flat().filter((v) => v != null))
  const maximum = percent ? 100 : Math.max(1, Math.ceil(peak / 100)) * 100

  return (
    <section aria-label={name} className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-5">
        <h3 className="flex items-center gap-9 font-heading text-[1.25em] font-bold tracking-tight narrow:gap-6 narrow:text-[1em]">
          <Icon name={icon} className={`size-22 narrow:size-17 ${color}`} />
          {name}
        </h3>
        <span
          className="text-muted narrow:text-[.75em]"
          title="Mean absolute difference over paired days"
        >
          {mean != null
            ? `Avg ${field === 'target' ? 'gap' : 'error'} ${mean.toFixed(1)} ${percent ? 'pts' : 'kWh'}`
            : 'No paired days'}
          <span className="ml-10 whitespace-nowrap text-[.9em] text-[#92a2b6]">
            {paired.length}/{days.length}
            <span className="sr-only"> paired days</span>
          </span>
        </span>
      </div>

      <div
        className={`relative mt-32 mb-32 h-151 narrow:mt-24 narrow:mb-25 narrow:h-105 ${compact ? 'ml-40 narrow:ml-27' : ''}`}
      >
        {[0, 25, 50, 75, 100].map((p) => (
          <div
            key={p}
            style={{ bottom: `${p}%` }}
            className={`absolute w-full border-t ${p === 0 ? 'border-baseline/70' : 'border-guide/80'} ${p % 50 ? 'narrow:hidden' : ''}`}
          >
            {compact && p % 50 === 0 && (
              <span className="absolute right-full mr-6 -translate-y-1/2 font-number text-[.825em] text-[#92a2b6] narrow:mr-4 narrow:text-[.65em]">
                {Math.round((p * maximum) / 100)}
              </span>
            )}
          </div>
        ))}
        <div className="absolute inset-0 flex" onPointerLeave={() => hover(null)}>
          {rows.map((pair, index) => (
            <DayBars key={days[index].date} {...props} {...{ index, pair, maximum }} />
          ))}
        </div>
      </div>
    </section>
  )
}

export function History({ model, history }: { model: Model; history: HistoryDay[] }) {
  const [power, setPower] = useState(true)
  const [span, setSpan] = useState(7)
  const [hovered, hover] = useState<string | null>(null)
  const [pinned, pin] = useState<string | null>(null)
  const days = history.slice(-span)
  const current = days.find((d) => d.date === (hovered ?? pinned))
  const range = days.length ? `${label(days[0].date)} – ${label(days.at(-1)!.date)}` : ''
  const metrics = power ? energy : battery
  const any = days.some((day) =>
    metrics.some((field) => values(day, model, field).some((v) => v != null)),
  )
  const message = current && note(current, model, !power)

  function changeSpan(n: number) {
    setSpan(n)
    hover(null)
    pin(null)
  }

  const select = (day: string | null) => {
    hover(null)
    pin(day === pinned ? null : day)
  }

  return (
    <section
      aria-label="Forecast vs. actual"
      className="border-t border-line pt-24 narrow:pt-18"
    >
      <div className="flex items-center gap-16 narrow:grid narrow:grid-cols-2 narrow:gap-12">
        <h2 className="font-heading text-[1.625em] font-bold tracking-tight narrow:col-span-2 narrow:text-[1.2em]">
          Forecast vs. actual
        </h2>
        <span className="mr-auto text-muted narrow:hidden">
          {model} · {range}
        </span>
        <div role="group" aria-label="Comparison" className={switcher}>
          {option('Energy', power, () => setPower(true))}
          {option('Battery', !power, () => setPower(false))}
        </div>
        <div role="group" aria-label="History period" className={switcher}>
          {option('7 days', span === 7, () => changeSpan(7))}
          {option('30 days', span === 30, () => changeSpan(30))}
        </div>
      </div>

      <div className="mt-12 flex flex-wrap items-center gap-x-22 gap-y-8 text-[.94em] text-muted narrow:mt-20 narrow:gap-x-11 narrow:text-[.75em]">
        <span className="flex items-center gap-7">
          <span className={`size-13 rounded-[2px] ${striped}`} />
          {power ? 'Forecast' : 'Suggested / modeled'}
        </span>
        <span className="flex items-center gap-7">
          <span className="size-13 rounded-[2px] bg-current" />
          {power ? 'Actual' : manualTarget + ' / measured low'}
        </span>
        <span className="ml-auto text-[#92a2b6] narrow:hidden">
          {any ? 'Select a day for details' : 'Completed days only'}
        </span>
        <span className="ml-auto text-[#92a2b6] hidden narrow:block">
          {model}
          {power && ' · ' + range}
        </span>
      </div>

      {any ? (
        <div
          className="relative mt-20 grid grid-cols-2 gap-x-66 gap-y-24 narrow:mt-19 narrow:grid-cols-1
          before:absolute before:inset-y-0 before:left-1/2 before:w-px before:bg-line narrow:before:hidden"
        >
          {metrics.map((field) => (
            <Bars
              key={field}
              {...{ model, days, field, select, hover }}
              selected={current?.date ?? null}
            />
          ))}
        </div>
      ) : (
        <div className="grid min-h-200 place-content-center gap-12 text-center narrow:min-h-160">
          <p className="font-heading text-[1.25em] font-bold">No completed forecasts yet</p>
          <p className="text-muted narrow:text-[.875em]">
            {model} · 0 of {span} days available
          </p>
        </div>
      )}

      <footer
        className="mt-15 flex min-h-48 flex-wrap items-center gap-x-22 border-t border-line text-muted narrow:mt-15 narrow:min-h-46 narrow:gap-x-10 narrow:text-[.75em]"
        aria-live="polite"
      >
        {current ? (
          <>
            <strong className="text-ink">{label(current.date)}</strong>
            {metrics.map((field) => (
              <span key={field} className={fields[field][1]}>
                <span className="narrow:hidden">
                  {field === 'target' ? 'Suggested / ' + manualTarget : fields[field][0]}{' '}
                </span>
                {values(current, model, field)
                  .map((v) => (v == null ? '—' : Math.round(v)))
                  .join(' / ')}
                {power ? ' kWh' : '%'}
              </span>
            ))}
            <button
              type="button"
              aria-label="Close details"
              onClick={() => select(null)}
              className="ml-auto size-36 cursor-pointer text-[1.5em]"
            >
              ×
            </button>
            {message && <span className="basis-full">{message}</span>}
          </>
        ) : (
          <>
            <span>
              Read only
              <span className="narrow:hidden">
                {' '}
                · Predictions never change inverter settings
              </span>
            </span>
            <span className="ml-auto">
              {any ? (
                <>
                  <span className="hidden narrow:inline">Tap a day for details</span>
                  <span className="narrow:hidden">All times Eastern</span>
                </>
              ) : (
                'All times Eastern'
              )}
            </span>
          </>
        )}
      </footer>
    </section>
  )
}
