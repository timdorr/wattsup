import { windowMs, type Bucket, type Grid } from '../../model'

import { Icon } from './icons'
import { Trace } from './Trace'

const left = 97
const right = 1196
const width = right - left
const ticks = [0, 1, 2, 3, 4, 5, 6]

interface HistoryProps {
  history: Bucket[]
  outages: Grid['outages']
  end: number
  clock: Intl.DateTimeFormat
  stale: boolean
}

function Legend({ name, color }: { name: string; color: string }) {
  return (
    <span className="flex items-center gap-15 font-heading text-legend font-bold">
      <span className={`grid h-6 w-29 place-content-center bg-current ${color}`}>
        <span className="size-13 rounded-full bg-current" />
      </span>
      {name}
    </span>
  )
}

function Directions() {
  return (
    <div
      className="ml-auto mr-42 flex gap-60 text-[1.625rem] text-label
        narrow:mr-0 narrow:flex-col narrow:gap-4"
    >
      <span className="flex items-center gap-10">
        <Icon name="up" className="size-30" />
        Discharge / import
      </span>

      <span className="flex items-center gap-10">
        <Icon name="down" className="size-30" />
        Charge / export
      </span>
    </div>
  )
}

function limits(history: Bucket[]) {
  let generation = 20_000
  let exchange = 12_000

  for (const { min, max } of history) {
    generation = Math.max(generation, max.solar ?? 0, max.home ?? 0)
    exchange = Math.max(
      exchange,
      max.battery ?? 0,
      max.grid ?? 0,
      -(min.battery ?? 0),
      -(min.grid ?? 0),
    )
  }

  return {
    generation: Math.ceil(generation / 4_000) * 4,
    exchange: Math.ceil(exchange / 4_000) * 4,
  }
}

function Plot({
  history,
  stale,
  end,
  clock,
  outages,
  signed,
  limit,
}: HistoryProps & { signed: boolean; limit: number }) {
  const height = signed ? 175 : 183
  const labels = signed ? [`+${limit} kW`, 0, `−${limit}`] : [`${limit} kW`, limit / 2, 0]
  const start = end - windowMs

  const x = (at: number) => left + width * Math.max(0, Math.min(1, (at - start) / windowMs))
  const y = (watts: number) => (height * (1 - watts / (limit * 1000))) / (signed ? 2 : 1)

  const primary = signed ? 'battery' : 'solar'
  const secondary = signed ? 'grid' : 'home'
  const a = history.at(-1)?.[primary]
  const b = history.at(-1)?.[secondary]

  // Avoid hiding one endpoint behind the other when the lines converge.
  const overlap = a != null && b != null && Math.abs(y(a) - y(b)) < 18
  const chart = { history, x, y, height, showTip: !stale && !overlap }

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${right} ${signed ? 223 : height}`}
      className="w-full overflow-visible fill-muted font-number tabular-nums narrow:[&_text]:text-[32px]"
    >
      {outages.map(({ start, end: restored }) => {
        const duration = x(restored ?? end) - x(start)
        if (duration <= 0) return null

        return (
          <g key={start} transform={`translate(${x(start)})`}>
            <rect width={duration} height={height} className="fill-outage/15" />
            <path
              d={`M0 0V${height}`}
              strokeWidth="3"
              strokeDasharray="6 6"
              className="stroke-outage"
            />
          </g>
        )
      })}

      {labels.map((label, index) => {
        const zero = signed && index === 1

        return (
          <g key={label} transform={`translate(0 ${(index * height) / 2})`}>
            <line
              x1={left}
              x2={right}
              className={zero ? 'stroke-[#617387]' : 'stroke-line'}
              strokeWidth={zero ? 2 : 1.4}
            />
            <text x={left - 18} y="8" textAnchor="end" fontSize="23">
              {label}
            </text>
          </g>
        )
      })}

      {ticks.map((tick) => {
        const at = start + (tick * windowMs) / 6

        return (
          <g key={tick} transform={`translate(${x(at)})`}>
            {tick > 0 && tick < 6 && (
              <line y2={height} stroke="#223142" strokeDasharray="6 6" strokeWidth="1.4" />
            )}

            {signed && (
              <text y={height + 48} textAnchor="middle" fontSize="26">
                {clock.format(at).split(/\s/)[0]}
              </text>
            )}
          </g>
        )
      })}

      <Trace series={primary} {...chart} />
      <Trace series={secondary} {...chart} />
    </svg>
  )
}

export function History(props: HistoryProps) {
  const { generation, exchange } = limits(props.history)
  const hasReadings = props.history.some(
    ({ solar, home, battery, grid }) =>
      solar !== null || home !== null || battery !== null || grid !== null,
  )

  return (
    <section aria-label="Power history" className="narrow:pr-32">
      <h2 className="flex h-34 items-center gap-52 pl-6">
        <Legend name="Solar" color="text-solar" />
        <Legend name="Home" color="text-home" />

        <span className="ml-auto text-[1.6875rem] text-muted">
          {props.stale && hasReadings ? (
            <span className="text-warning">Through {props.clock.format(props.end)}</span>
          ) : (
            'Last 3 hours'
          )}
        </span>
      </h2>

      <div className="mt-39">
        <Plot {...props} limit={generation} signed={false} />
      </div>

      <h2 className="mt-42 flex h-34 items-center gap-52 pl-6 narrow:h-68">
        <Legend name="Battery" color="text-battery" />
        <Legend name="Grid" color="text-grid" />

        <Directions />
      </h2>

      <div className="mt-31">
        <Plot {...props} limit={exchange} signed />
      </div>
    </section>
  )
}
