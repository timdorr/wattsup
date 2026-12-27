import type { Bucket } from '../model'
import type { RangeKey } from '../ranges'

import { Icon } from './icons'
import { PlotFrame, type ChartProps } from './PlotFrame'
import { RangeSelector } from './RangeSelector'

interface HistoryProps extends ChartProps {
  pendingRange: RangeKey | null
  onRangeChange: (range: RangeKey) => void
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
      className="ml-auto mr-28 flex gap-48 text-caption text-label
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

function Plot(props: ChartProps & { signed: boolean; limit: number }) {
  const { signed, limit } = props
  const height = signed ? 175 : 183
  const labels = signed ? [`+${limit} kW`, 0, `−${limit}`] : [`${limit} kW`, limit / 2, 0]

  const y = (watts: number) => (height * (1 - watts / (limit * 1000))) / (signed ? 2 : 1)

  return (
    <PlotFrame
      {...props}
      series={signed ? ['battery', 'grid'] : ['solar', 'home']}
      y={y}
      height={height}
    >
      {labels.map((label, index) => (
        <div
          key={label}
          style={{ top: `${50 * index}%` }}
          className={`absolute w-full border-t
              ${signed && index === 1 ? 'border-baseline' : 'border-line'}`}
        >
          <span className="absolute right-full mr-18 -translate-y-1/2 text-scale narrow:mr-12">
            {label}
          </span>
        </div>
      ))}
    </PlotFrame>
  )
}

export function History(props: HistoryProps) {
  const { range, history, historyLoading } = props.snapshot
  const { generation, exchange } = limits(history)

  return (
    <section
      aria-label="Power history"
      className={`col-start-1 row-start-1 flex min-h-0 flex-col narrow:mt-24
        ${props.sidebar ? 'row-span-2' : ''}`}
    >
      <div className="flex h-42 items-center gap-44 pl-6 narrow:h-auto narrow:gap-32 narrow:pl-0 max-[350px]:gap-16">
        <Legend name="Solar" color="text-solar" />
        <Legend name="Home" color="text-home" />

        <RangeSelector
          range={range}
          pendingRange={props.pendingRange}
          onRangeChange={props.onRangeChange}
          loading={historyLoading}
        />
      </div>

      <Plot {...props} limit={generation} signed={false} />

      <div
        className="mt-(--chart-gap) flex h-42 items-center gap-x-44 pl-6
        narrow:mt-48 narrow:h-auto phone:flex-wrap narrow:gap-x-32 narrow:pl-0"
      >
        <Legend name="Battery" color="text-battery" />
        <Legend name="Grid" color="text-grid" />

        <Directions />
      </div>

      <Plot {...props} limit={exchange} signed />
    </section>
  )
}
