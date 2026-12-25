import { windowMs, type Bucket, type Today } from '../../model'

import { Icon } from './icons'
import { Trace } from './Trace'

interface SummaryProps {
  history: Bucket[]
  soc: number | null
  today: Today
  stale: boolean
  clock: Intl.DateTimeFormat
  end: number
}

function Level({ history, soc, stale, end, clock }: SummaryProps) {
  const levels = history.flatMap(({ min, max }) => [min.soc, max.soc]).filter((n) => n !== null)
  const low = Math.min(...levels)
  const range = Math.max(1, Math.max(...levels) - low)

  const x = (at: number) => 4 + 461 * Math.max(0, Math.min(1, (at - end + windowMs) / windowMs))
  const y = (percent: number) => 95 - (94 * (percent - low)) / range

  const first = history[0]?.soc
  const level = soc === null ? 'N/A' : `${Math.round(soc)}%`

  return (
    <section>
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
          <span className="-mt-20 font-number text-percent font-bold tracking-tight text-battery">
            {level}
          </span>
        )}
      </div>

      <svg viewBox="0 0 470 110" className="mt-38 w-full overflow-visible" aria-hidden="true">
        <Trace series="soc" history={history} x={x} y={y} height={110} showTip={!stale} />

        {first != null && <circle cx="4" cy={y(first)} r="4.5" className="fill-battery" />}

        {first != null && (
          <text
            y={y(first) + (y(first) > 50 ? -24 : 42)}
            className="fill-label stroke-canvas font-number"
            paintOrder="stroke"
            strokeWidth="5"
            fontSize="27"
          >
            {Math.round(first)}%
          </text>
        )}
      </svg>

      <div className="mt-13 flex justify-between text-caption text-muted">
        <span>{stale ? clock.format(end - windowMs) : '3 hours ago'}</span>
        <span className={stale ? 'text-warning' : ''}>{stale ? clock.format(end) : 'Now'}</span>
      </div>
    </section>
  )
}

function Totals({ today, stale, end, clock }: SummaryProps) {
  const metrics = [
    { label: 'Solar generated', value: today.solar, color: 'text-solar' },
    { label: 'Home used', value: today.home, color: 'text-home' },
    { label: 'Grid import', value: today.imported, icon: 'up' },
    { label: 'Grid export', value: today.exported, icon: 'down' },
  ] as const

  return (
    <section className="mt-29 border-t-[0.1rem] border-line pt-25">
      <div className="flex items-baseline justify-between">
        <h2 className="font-heading text-title font-bold tracking-[-0.02em]">Today</h2>

        <span className="text-[1.625rem] text-muted">
          {today.incomplete && <span className="text-warning">Incomplete · </span>}
          {stale && !today.incomplete && `To ${clock.format(end)} · `}
          kWh
        </span>
      </div>

      <dl className="mt-33 grid gap-y-27">
        {metrics.map((metric) => (
          <div key={metric.label} className="flex items-baseline justify-between">
            <dt className="flex items-center gap-10 text-legend tracking-[-0.008em] text-label">
              {'icon' in metric ? (
                <Icon name={metric.icon} className="size-24 text-grid" />
              ) : (
                <span className={`mx-5 size-14 rounded-full bg-current ${metric.color}`} />
              )}
              {metric.label}
            </dt>

            <dd className="font-number text-total font-bold tabular-nums tracking-[-0.016em]">
              {metric.value.toFixed(1)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function Summary(props: SummaryProps) {
  return (
    <aside
      className="h-584 border-l-[0.1rem] border-line pl-60
        narrow:h-auto narrow:border-0 narrow:pl-0"
    >
      <Level {...props} />

      <Totals {...props} />
    </aside>
  )
}
