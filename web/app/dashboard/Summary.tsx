import type { SetTarget } from '../../routes/dashboard'
import type { Chart, Live } from '../../server/dashboard'
import { LevelPlot, type ChartProps } from '../charts/Plot'
import { Sparkline } from '../charts/Sparkline'
import { isFresh } from '../freshness'
import { predictionRange, type RangeKey } from '../ranges'
import { chargeColor } from '../thresholds'

import { clock } from './clock'
import { Icon } from './icons'
import { OvernightTarget } from './OvernightTarget'
import { Prediction } from './Prediction'

interface LevelProps extends Pick<Live, 'schedule' | 'prediction'> {
  setTarget?: SetTarget | undefined
  soc: Live['latest']['soc']
  plot: ChartProps
  range: RangeKey
  now: number
}

export function BatteryLevel({
  setTarget,
  soc,
  schedule,
  prediction,
  plot,
  range,
  now,
}: LevelProps) {
  const fresh = isFresh(soc, now)

  return (
    <section
      className="col-start-1 row-start-2 mt-(--chart-gap) flex h-(--level-height) min-w-0
        flex-col narrow:mt-40 narrow:h-auto narrow:border-b narrow:border-line narrow:pb-36"
    >
      <div className="relative flex items-center gap-x-16 narrow:flex-wrap narrow:gap-x-12">
        <h2 className="font-heading text-detail font-bold tracking-[-0.017em]">
          Battery level
        </h2>

        <span
          className={`font-number text-level font-bold tracking-tight transition-colors duration-300
            motion-reduce:transition-none
            ${soc && fresh ? chargeColor(soc.value) : 'text-muted'}`}
        >
          {soc && !fresh && (
            <span>
              <Icon name="clock" className="mr-6 inline size-24 align-middle text-warning" />
              <span className="sr-only">Last </span>
            </span>
          )}
          {soc ? `${Math.round(soc.value)}%` : 'N/A'}
        </span>

        <OvernightTarget schedule={schedule} setTarget={setTarget} />

        <div className="ml-auto flex items-center narrow:w-full">
          <Prediction
            prediction={prediction}
            schedule={schedule}
            soc={soc?.value}
            range={predictionRange(range)}
          />
        </div>
      </div>

      <LevelPlot {...plot} />
    </section>
  )
}

const metrics = [
  { label: 'Solar generated', field: 'solar', color: 'text-solar' },
  { label: 'Home used', field: 'home', color: 'text-home' },
  { label: 'Grid import', field: 'imported', color: 'text-grid', icon: 'up' },
  { label: 'Grid export', field: 'exported', color: 'text-grid', icon: 'down' },
] as const

interface TotalsProps {
  today?: Live['today']
  slots?: Chart['today']
  stale: boolean
  end: number
}

export function Totals({ today, slots = [], stale, end }: TotalsProps) {
  const exchangePeak = Math.max(
    ...slots.flatMap(({ imported, exported }) => [imported, exported]),
  )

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
        {metrics.map(({ label, field, color, ...metric }) => (
          <div key={label} className="relative flex items-baseline justify-between">
            <Sparkline
              points={slots.map((slot) => ({ at: slot.at, value: slot[field] }))}
              color={color}
              peak={'icon' in metric ? exchangePeak : undefined}
            />

            <dt className="relative flex items-center gap-10 text-tick narrow:text-legend tracking-[-0.008em] text-label">
              {'icon' in metric ? (
                <Icon name={metric.icon} className={`size-24 ${color}`} />
              ) : (
                <span className={`mx-5 size-14 rounded-full bg-current ${color}`} />
              )}
              {label}
            </dt>

            <dd className="relative font-number text-energy font-bold tabular-nums tracking-[-0.016em]">
              {today ? today[field].toFixed(1) : 'N/A'}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
