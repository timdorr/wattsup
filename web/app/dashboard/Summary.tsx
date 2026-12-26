import type { BatteryPrediction, Bucket, Grid, Today, PowerPoint } from '../../model'
import { predictionRange, type RangeKey } from '../../ranges'
import { chargeColor, type Thresholds } from '../../thresholds'

import { Icon } from './icons'
import { Crosshair } from './Inspection'
import { PlotFrame } from './PlotFrame'
import { Prediction } from './Prediction'
import type { Traces } from './series'
import { Sparkline } from './Sparkline'
import type { Timeline } from './timeline'
import { Trace } from './Trace'

interface SummaryProps {
  stale: boolean
  clock: Intl.DateTimeFormat
  end: number
}

interface LevelProps {
  now: number
  clock: Intl.DateTimeFormat
  range: RangeKey
  prediction: BatteryPrediction | null
  outages: Grid['outages']
  sidebar: boolean
  stale: boolean
  axis: Timeline
  history: Bucket[]
  traces: Traces
  soc: number | null
  thresholds: Thresholds
}

export function BatteryLevel({
  now,
  clock,
  history,
  soc,
  stale,
  axis,
  thresholds,
  traces,
  range,
  prediction,
  outages,
  sidebar,
}: LevelProps) {
  const { bucketMs, position } = axis
  const levels = history.flatMap(({ min, max }) => [min.soc, max.soc]).filter((n) => n !== null)
  const low = Math.min(...levels)
  const span = Math.max(1, Math.max(...levels) - low)

  const width = sidebar ? 440 : 1100
  const x = (at: number) => width * position(at)
  const y = (percent: number) => 110 - (110 * (percent - low)) / span

  const first = traces.soc.runs[0]?.[0]
  const level = soc === null ? 'N/A' : `${Math.round(soc)}%`
  const unavailable = stale || soc === null
  const interval = predictionRange(range)
  const layout = sidebar
    ? 'col-start-2 row-start-1 border-l border-line pl-43 pb-24'
    : 'col-start-1 row-start-2 mt-(--chart-gap) h-(--level-height)'

  return (
    <section
      className={`flex flex-col narrow:mt-40 narrow:h-auto narrow:border-l-0 narrow:border-b
        narrow:border-line narrow:pb-36 narrow:pl-0 ${layout}`}
    >
      <div
        className={`flex items-center gap-x-36 narrow:flex-wrap narrow:gap-x-12
        ${sidebar ? 'flex-wrap' : ''}`}
      >
        <h2 className="font-heading text-detail font-bold tracking-[-0.017em]">
          Battery level
        </h2>

        <span
          className={`font-number font-bold tracking-tight transition-colors duration-300
            motion-reduce:transition-none narrow:ml-auto max-[380px]:order-1
            ${sidebar ? 'ml-auto text-percent' : 'text-level'}
            ${unavailable ? 'text-muted' : chargeColor(soc, thresholds)}`}
        >
          {stale && soc !== null && 'Last '}
          {level}
        </span>

        {prediction && (
          <div
            className={`relative flex items-center justify-between gap-36 narrow:w-full narrow:gap-8 max-[380px]:contents
            ${sidebar ? 'w-full' : 'ml-auto'}`}
          >
            <Prediction
              prediction={prediction}
              range={interval}
              clock={clock}
              now={now}
              sidebar={sidebar}
            />

            {!sidebar && prediction.state !== 'unavailable' && (
              <span className="text-scale text-muted">{interval} avg</span>
            )}
          </div>
        )}
      </div>

      <PlotFrame axis={axis} outages={outages} sidebar={sidebar} level>
        {first != null && (
          <span
            className="absolute right-full mr-16 -translate-y-1/2 text-scale text-label"
            style={{ top: `${(y(first.y) * 100) / 110}%` }}
          >
            {Math.round(first.y)}%
          </span>
        )}

        <svg className="absolute size-full overflow-visible" aria-hidden="true">
          <Trace
            series="soc"
            traces={traces}
            bucketMs={bucketMs}
            thresholds={thresholds}
            x={x}
            y={y}
            width={width}
            height={110}
            showTip={!stale}
          />

          {first != null && (
            <circle
              cx={`${(x(first.x) * 100) / width}%`}
              cy={`${(y(first.y) * 100) / 110}%`}
              className="fill-battery [r:0.28rem] narrow:[r:3px]"
            />
          )}
        </svg>

        <Crosshair series={['soc']} x={x} y={y} width={width} height={110} />
      </PlotFrame>
    </section>
  )
}

interface TotalsProps extends SummaryProps {
  today: Today
  dailyPower: PowerPoint[]
}

export function Totals({ today, dailyPower, stale, end, clock }: TotalsProps) {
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
