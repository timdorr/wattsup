import type { Bucket, Today, PowerPoint } from '../../model'
import { rangeSpec, type RangeKey } from '../../ranges'
import { chargeColor, type Thresholds } from '../../thresholds'

import { Icon } from './icons'
import { Crosshair } from './Inspection'
import { Sparkline } from './Sparkline'
import { Trace } from './Trace'

interface SummaryProps {
  stale: boolean
  clock: Intl.DateTimeFormat
  end: number
}

interface LevelProps extends SummaryProps {
  history: Bucket[]
  gapMs: number
  soc: number | null
  thresholds: Thresholds
  range: RangeKey
  timeZone: string
}

export function BatteryLevel({
  history,
  soc,
  stale,
  end,
  clock,
  timeZone,
  range,
  thresholds,
  gapMs,
}: LevelProps) {
  const { windowMs, bucketMs } = rangeSpec(range)
  const levels = history.flatMap(({ min, max }) => [min.soc, max.soc]).filter((n) => n !== null)
  const low = Math.min(...levels)
  const span = Math.max(1, Math.max(...levels) - low)

  const x = (at: number) => 4 + 461 * Math.max(0, Math.min(1, (at - end + windowMs) / windowMs))
  const y = (percent: number) => 95 - (94 * (percent - low)) / span

  const first = history[0]?.soc
  const level = soc === null ? 'N/A' : `${Math.round(soc)}%`

  const longRange = range.endsWith('d') || range === '24h'
  const date = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' })
  const startLabel = (longRange ? date : clock).format(end - windowMs)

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

      <div className="relative mt-38 h-(--level-height) narrow:mt-28">
        <svg className="size-full overflow-visible" aria-hidden="true">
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
              cx="1%"
              cy={`${(y(first) * 100) / 110}%`}
              className="fill-battery [r:0.28rem] narrow:[r:3px]"
            />
          )}

          {first != null && !longRange && (
            <text
              y={y(first) > 50 ? '28%' : '82%'}
              className="fill-label stroke-canvas font-number text-tick"
              paintOrder="stroke"
              strokeWidth="4"
            >
              {Math.round(first)}%
            </text>
          )}
        </svg>

        <Crosshair series={['soc']} x={x} y={y} width={470} height={110} />
      </div>

      <div className="mt-13 flex justify-between text-caption text-muted">
        <span>
          {startLabel}
          {longRange && first != null && ` · ${Math.round(first)}%`}
        </span>
        <span className={stale ? 'text-warning' : ''}>{stale ? clock.format(end) : 'Now'}</span>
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
