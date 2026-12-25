import type { Bucket, Grid } from '../../model'
import type { RangeKey } from '../../ranges'

import type { Thresholds } from '../../thresholds'

import { Crosshair } from './Inspection'
import { Icon } from './icons'
import { RangeSelector } from './RangeSelector'
import { timeline } from './timeline'
import { Trace } from './Trace'

const width = 1100

interface HistoryProps {
  history: Bucket[]
  gapMs: number
  thresholds: Thresholds
  outages: Grid['outages']
  end: number
  timeZone: string
  stale: boolean
  range: RangeKey
  pendingRange: RangeKey | null
  onRangeChange: (range: RangeKey) => void
  loading: boolean
}

function Legend({ name, color }: { name: string; color: string }) {
  return (
    <span className="flex items-center gap-15 narrow:gap-10 font-heading text-legend font-bold">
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
      className="ml-auto mr-42 flex gap-60 text-tick text-label
        narrow:mr-0 narrow:gap-20 phone:mt-22 phone:w-full phone:justify-between phone:gap-6"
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

interface PlotProps {
  history: Bucket[]
  gapMs: number
  thresholds: Thresholds
  outages: Grid['outages']
  axis: ReturnType<typeof timeline>
  stale: boolean
  signed: boolean
  limit: number
}

function TimeGrid({ axis, outages }: Pick<PlotProps, 'axis' | 'outages'>) {
  const { ticks, position, boundaries, end } = axis

  return (
    <>
      {!axis.multiDay &&
        ticks.slice(1, -1).map(({ at }, index) => (
          <div
            key={at}
            className={`absolute h-full border-l border-dashed border-[#223142]
              ${index % 2 === 0 ? 'phone:hidden' : ''}`}
            style={{ left: `${100 * position(at)}%` }}
          />
        ))}

      {boundaries.map((at) => (
        <div
          key={at}
          className="absolute h-full border-l border-line/80"
          style={{ left: `${100 * position(at)}%` }}
        />
      ))}

      {outages.map(({ start, end: restored }) => {
        const duration = position(restored ?? end) - position(start)
        if (duration <= 0) return null

        return (
          <div
            key={start}
            className="absolute h-full border-l-[0.15rem] border-dashed border-outage bg-outage/15"
            style={{ left: `${100 * position(start)}%`, width: `${duration * 100}%` }}
          />
        )
      })}
    </>
  )
}

function Plot({ history, outages, axis, stale, signed, limit, gapMs, thresholds }: PlotProps) {
  const { ticks, bucketMs, position } = axis
  const height = signed ? 175 : 183
  const labels = signed ? [`+${limit} kW`, 0, `−${limit}`] : [`${limit} kW`, limit / 2, 0]

  const x = (at: number) => width * position(at)
  const y = (watts: number) => (height * (1 - watts / (limit * 1000))) / (signed ? 2 : 1)
  const primary = signed ? 'battery' : 'solar'
  const secondary = signed ? 'grid' : 'home'
  const a = history.at(-1)?.[primary]
  const b = history.at(-1)?.[secondary]

  // Avoid hiding one endpoint behind the other when the lines converge.
  const overlap = a != null && b != null && Math.abs(y(a) - y(b)) < 18
  const chart = {
    history,
    x,
    y,
    width,
    height,
    bucketMs,
    gapMs,
    thresholds,
    showTip: !stale && !overlap,
  }

  return (
    <div className="ml-97 font-number tabular-nums text-muted narrow:ml-100 narrow:mr-40">
      <div className="relative h-(--plot-height)">
        {labels.map((label, index) => (
          <div
            key={label}
            style={{ top: `${50 * index}%` }}
            className={`absolute w-full border-t
              ${signed && index === 1 ? 'border-[#617387]' : 'border-line'}`}
          >
            <span className="absolute right-full mr-18 -translate-y-1/2 text-scale narrow:mr-12">
              {label}
            </span>
          </div>
        ))}

        <TimeGrid axis={axis} outages={outages} />

        <svg aria-hidden="true" className="absolute size-full overflow-visible">
          <Trace series={primary} {...chart} />
          <Trace series={secondary} {...chart} />
        </svg>

        <Crosshair series={[primary, secondary]} x={x} y={y} width={width} height={height} />
      </div>

      {signed && (
        <div className="relative mt-23 h-26 text-tick narrow:h-54">
          {ticks.map(({ at, label, detail }) => (
            <div
              key={at}
              className="absolute flex w-0 flex-col items-center gap-8 phone:even:hidden"
              style={{ left: `${100 * position(at)}%` }}
            >
              <span>{label}</span>
              {detail && <span className="text-scale">{detail}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function History(props: HistoryProps) {
  const { history, outages, range, stale, end, timeZone } = props
  const { generation, exchange } = limits(history)
  const axis = timeline(range, end, timeZone)
  const plots = {
    history,
    outages,
    axis,
    stale,
    gapMs: props.gapMs,
    thresholds: props.thresholds,
  }

  return (
    <section
      aria-label="Power history"
      className="col-start-1 row-start-1 row-span-2 narrow:row-auto narrow:mt-24"
    >
      <div className="flex h-34 items-center gap-52 pl-6 narrow:h-auto narrow:gap-32 narrow:pl-0">
        <Legend name="Solar" color="text-solar" />
        <Legend name="Home" color="text-home" />

        <RangeSelector
          range={range}
          pendingRange={props.pendingRange}
          onRangeChange={props.onRangeChange}
          loading={props.loading}
        />
      </div>

      <div className="mt-39 narrow:mt-42">
        <Plot {...plots} limit={generation} signed={false} />
      </div>

      <div
        className="mt-42 flex h-34 items-center gap-x-52 pl-6
        narrow:mt-54 narrow:h-auto phone:flex-wrap narrow:gap-x-32 narrow:pl-0"
      >
        <Legend name="Battery" color="text-battery" />
        <Legend name="Grid" color="text-grid" />

        <Directions />
      </div>

      <div className="mt-31 narrow:mt-42">
        <Plot {...plots} limit={exchange} signed />
      </div>
    </section>
  )
}
