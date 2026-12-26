import type { BatteryPrediction, Bucket, Today, PowerPoint } from '../../model'
import { predictionRange, type RangeKey } from '../../ranges'
import { chargeColor, type Thresholds } from '../../thresholds'

import { Icon } from './icons'
import { Crosshair } from './Inspection'
import { Prediction } from './Prediction'
import { Sparkline } from './Sparkline'
import { TimeAxis, TimeGrid } from './TimeAxis'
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
  stale: boolean
  axis: Timeline
  history: Bucket[]
  gapMs: number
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
  gapMs,
  range,
  prediction,
}: LevelProps) {
  const { bucketMs, position } = axis
  const levels = history.flatMap(({ min, max }) => [min.soc, max.soc]).filter((n) => n !== null)
  const low = Math.min(...levels)
  const span = Math.max(1, Math.max(...levels) - low)

  const x = (at: number) => 470 * position(at)
  const y = (percent: number) => 110 - (110 * (percent - low)) / span

  const first = history[0]?.soc
  const firstLabel = first != null ? Math.round(first) + '%' : null
  const dense = axis.multiDay || axis.twoRows
  const chartSize = prediction
    ? 'mt-10 h-[calc(var(--level-height)-0.75rem)] narrow:mt-8 narrow:h-(--level-height)'
    : 'mt-38 h-(--level-height) narrow:mt-28'
  const level = soc === null ? 'N/A' : `${Math.round(soc)}%`

  return (
    <section
      className="col-start-2 row-start-1 border-l-[0.1rem] border-line pl-60
        narrow:col-start-auto narrow:border-b narrow:border-l-0 narrow:pl-0 narrow:pb-36"
    >
      <div className="flex h-34 items-center justify-between">
        <h2 className="font-heading text-detail font-bold tracking-[-0.017em]">
          Battery level
        </h2>

        {stale || soc === null ? (
          <span className="-mt-7 font-number text-total font-bold tracking-tight text-muted">
            {soc !== null && 'Last '}
            {level}
          </span>
        ) : (
          <span
            className={`-mt-20 font-number text-percent font-bold tracking-tight
              transition-colors duration-300 motion-reduce:transition-none
              ${chargeColor(soc, thresholds)}`}
          >
            {level}
          </span>
        )}
      </div>

      {prediction && (
        <Prediction
          prediction={prediction}
          range={predictionRange(range)}
          clock={clock}
          now={now}
        />
      )}

      <div className={dense ? 'ml-76 narrow:ml-80' : ''}>
        <div className={`relative ${chartSize}`}>
          {dense && first != null && (
            <span
              className="absolute right-full mr-12 -translate-y-1/2 text-scale text-label"
              style={{ top: `${(y(first) * 100) / 110}%` }}
            >
              {firstLabel}
            </span>
          )}

          <TimeGrid axis={axis} compact />

          <svg className="absolute size-full overflow-visible" aria-hidden="true">
            <Trace
              series="soc"
              history={history}
              bucketMs={bucketMs}
              gapMs={gapMs}
              thresholds={thresholds}
              x={x}
              y={y}
              width={470}
              height={110}
              showTip={!stale}
            />

            {first != null && (
              <circle
                cx="0"
                cy={`${(y(first) * 100) / 110}%`}
                className="fill-battery [r:0.28rem] narrow:[r:3px]"
              />
            )}

            {!dense && first != null && (
              <text
                y={y(first) > 50 ? '28%' : '82%'}
                className="fill-label stroke-canvas font-number text-tick"
                paintOrder="stroke"
                strokeWidth="4"
              >
                {firstLabel}
              </text>
            )}
          </svg>

          <Crosshair series={['soc']} x={x} y={y} width={470} height={110} />
        </div>

        <TimeAxis axis={axis} compact />
      </div>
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
    <section
      className="col-start-2 border-l-[0.1rem] border-line pt-29 pl-60
        narrow:col-start-auto narrow:border-l-0 narrow:pl-0 narrow:pt-48"
    >
      <div className="border-t-[0.1rem] border-line pt-25 narrow:pt-40">
        <div className="flex items-baseline justify-between">
          <h2 className="font-heading text-title font-bold tracking-[-0.02em]">Today</h2>

          <span className="text-tick text-muted">
            {stale && `To ${clock.format(end)} · `}
            kWh
          </span>
        </div>

        <dl className="mt-33 grid gap-y-(--total-gap)">
          {metrics.map((metric) => (
            <div key={metric.label} className="relative flex items-baseline justify-between">
              <Sparkline
                field={metric.field}
                points={dailyPower}
                color={'color' in metric ? metric.color : 'text-grid'}
                peak={'icon' in metric ? exchangePeak : undefined}
              />

              <dt className="relative flex items-center gap-10 text-legend tracking-[-0.008em] text-label">
                {'icon' in metric ? (
                  <Icon name={metric.icon} className="size-24 text-grid" />
                ) : (
                  <span className={`mx-5 size-14 rounded-full bg-current ${metric.color}`} />
                )}
                {metric.label}
              </dt>

              <dd className="relative font-number text-total font-bold tabular-nums tracking-[-0.016em]">
                {today[metric.field].toFixed(1)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}
