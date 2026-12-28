import { PowerPlot, type ChartProps } from '../charts/Plot'

import { Icon } from './icons'
import { RangeSelector, type SelectorProps } from './RangeSelector'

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

interface Props extends SelectorProps {
  plot: ChartProps
}

export function History({ plot, ...selector }: Props) {
  return (
    <section
      aria-label="Power history"
      className="col-start-1 row-start-1 flex min-h-0 flex-col narrow:mt-24"
    >
      <div className="flex h-42 items-center gap-44 pl-6 narrow:h-auto narrow:gap-32 narrow:pl-0 max-[350px]:gap-16">
        <Legend name="Solar" color="text-solar" />
        <Legend name="Home" color="text-home" />

        <RangeSelector {...selector} />
      </div>

      <PowerPlot {...plot} signed={false} />

      <div
        className="mt-(--chart-gap) flex h-42 items-center gap-x-44 pl-6
        narrow:mt-48 narrow:h-auto phone:flex-wrap narrow:gap-x-32 narrow:pl-0"
      >
        <Legend name="Battery" color="text-battery" />
        <Legend name="Grid" color="text-grid" />

        <Directions />
      </div>

      <PowerPlot {...plot} signed />
    </section>
  )
}
