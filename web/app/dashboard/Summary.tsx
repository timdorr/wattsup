import type { BatteryPrediction, Snapshot } from '../model'
import { predictionRange } from '../ranges'
import { chargeColor } from '../thresholds'

import { Icon } from './icons'
import { OvernightTarget } from './OvernightTarget'
import { PlotFrame, type ChartProps } from './PlotFrame'
import { Prediction } from './Prediction'
import { Sparkline } from './Sparkline'

interface LevelProps extends ChartProps {
  now: number
  clock: Intl.DateTimeFormat
  prediction: BatteryPrediction | null
}

export function BatteryLevel(props: LevelProps) {
  const { now, clock, stale, traces, prediction, sidebar } = props
  const { history, thresholds, range, reading } = props.snapshot
  const schedule = props.snapshot.overnight
  // A stalled stream cannot keep a confirmed target current indefinitely.
  const expired = schedule?.state === 'ready' && now >= schedule.expiresAt
  const overnight = expired ? { state: 'stale' as const } : schedule
  const soc = reading?.soc ?? null
  const levels = history.flatMap(({ min, max }) => [min.soc, max.soc]).filter((n) => n !== null)
  const low = Math.min(...levels)
  const span = Math.max(1, Math.max(...levels) - low)

  const y = (percent: number) => 110 - (110 * (percent - low)) / span

  const first = traces.soc.runs[0]?.[0]
  const level = soc === null ? 'N/A' : `${Math.round(soc)}%`
  const unavailable = stale || soc === null
  const interval = predictionRange(range)
  const levelStyle = overnight
    ? 'text-level'
    : sidebar
      ? 'ml-auto text-percent'
      : 'text-level narrow:ml-auto'
  const layout = sidebar
    ? 'col-start-2 row-start-1 border-l border-line pl-43 pb-24'
    : 'col-start-1 row-start-2 mt-(--chart-gap) h-(--level-height)'

  return (
    <section
      className={`flex min-w-0 flex-col narrow:mt-40 narrow:h-auto narrow:border-l-0 narrow:border-b
        narrow:border-line narrow:pb-36 narrow:pl-0 ${layout}`}
    >
      <div
        className={`relative flex items-center gap-x-16 narrow:flex-wrap narrow:gap-x-12
        ${sidebar ? 'flex-wrap' : ''}`}
      >
        <h2 className="font-heading text-detail font-bold tracking-[-0.017em]">
          Battery level
        </h2>

        <span
          className={`font-number font-bold tracking-tight transition-colors duration-300
            motion-reduce:transition-none
            ${levelStyle}
            ${unavailable ? 'text-muted' : chargeColor(soc, thresholds)}`}
        >
          {stale && soc !== null && (
            <span>
              <Icon name="clock" className="mr-6 inline size-24 align-middle text-warning" />
              <span className="sr-only">Last </span>
            </span>
          )}
          {level}
        </span>

        {overnight && <OvernightTarget overnight={overnight} clock={clock} sidebar={sidebar} />}

        {prediction && (
          <div
            className={`flex items-center justify-between gap-36 narrow:w-full narrow:gap-8
            ${sidebar ? 'w-full' : 'ml-auto'}`}
          >
            <Prediction
              prediction={expired ? { state: 'unavailable' } : prediction}
              soc={soc}
              overnight={overnight}
              range={interval}
              clock={clock}
              now={now}
              sidebar={sidebar}
            />

            {!sidebar && !overnight && prediction.state !== 'unavailable' && (
              <span className="text-scale text-muted max-[380px]:hidden">{interval} avg</span>
            )}
          </div>
        )}
      </div>

      <PlotFrame {...props} series={['soc']} y={y} height={110}>
        {first != null && (
          <span
            className="absolute right-full mr-16 -translate-y-1/2 text-scale text-label"
            style={{ top: `${(y(first.y) * 100) / 110}%` }}
          >
            {Math.round(first.y)}%
          </span>
        )}
      </PlotFrame>
    </section>
  )
}

interface TotalsProps {
  snapshot: Snapshot
  stale: boolean
  clock: Intl.DateTimeFormat
  end: number
}

export function Totals({ snapshot, stale, end, clock }: TotalsProps) {
  const { today, dailyPower } = snapshot
  const exchangePeak = Math.max(
    0,
    ...dailyPower.map((row) => Math.max(row.imported ?? 0, row.exported ?? 0)),
  )
  const metrics = [
    { label: 'Solar generated', field: 'solar', color: 'text-solar' },
    { label: 'Home used', field: 'home', color: 'text-home' },
    { label: 'Grid import', field: 'imported', icon: 'up' },
    { label: 'Grid export', field: 'exported', icon: 'down' },
  ] as const

  return (
    <section className="shrink-0 pt-30 narrow:pt-44">
      <div className="flex items-baseline justify-between">
        <h2 className="font-heading text-today font-bold tracking-[-0.02em]">Today</h2>

        <span className="text-tick text-muted">
          {stale && `To ${clock.format(end)} · `}
          kWh
        </span>
      </div>

      <dl
        className="mt-15 grid gap-y-(--total-gap) narrow:mt-28
        [text-shadow:0_0_3px_var(--color-canvas),0_0_1px_var(--color-canvas)]"
      >
        {metrics.map((metric) => (
          <div key={metric.label} className="relative flex items-baseline justify-between">
            <Sparkline
              field={metric.field}
              points={dailyPower}
              color={'color' in metric ? metric.color : 'text-grid'}
              peak={'icon' in metric ? exchangePeak : undefined}
            />

            <dt className="relative flex items-center gap-10 text-tick narrow:text-legend tracking-[-0.008em] text-label">
              {'icon' in metric ? (
                <Icon name={metric.icon} className="size-24 text-grid" />
              ) : (
                <span className={`mx-5 size-14 rounded-full bg-current ${metric.color}`} />
              )}
              {metric.label}
            </dt>

            <dd className="relative font-number text-energy font-bold tabular-nums tracking-[-0.016em]">
              {today[metric.field].toFixed(1)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
