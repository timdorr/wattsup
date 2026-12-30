import { useMemo, useState } from 'react'

import type { SetTarget } from '../../routes/dashboard'
import type { Chart, Live } from '../../server/dashboard'
import type { ChartProps } from '../charts/Plot'
import { mergePoints } from '../charts/points'
import { timeline } from '../charts/timeline'
import { Tooltip, type Cursor } from '../charts/Tooltip'
import { currentSchedule, isFresh, ongoing, powerStatus } from '../freshness'
import type { RangeKey } from '../ranges'

import { History } from './History'
import { Readings } from './Readings'
import { Footer, IncidentBanner } from './Status'
import { BatteryLevel, Totals } from './Summary'
import { Weather } from './Weather'

import './theme.css'

const unavailable = { state: 'unavailable' } as const

interface Props {
  setTarget?: SetTarget | undefined
  live?: Live
  chart?: Chart
  range: RangeKey
  now: number
  reconnecting: boolean
  weatherUrl: string
  pendingRange: RangeKey | null
  onRangeChange: (range: RangeKey) => void
}

interface PlotsProps extends Props {
  plot: Omit<ChartProps, 'cursor' | 'onInspect'>
}

function Plots(props: PlotsProps) {
  const { live, chart, range, now, reconnecting, pendingRange, onRangeChange } = props
  const [cursor, onInspect] = useState<Cursor | null>(null)
  const plot = { ...props.plot, cursor, onInspect }

  const { latest, schedule = unavailable, prediction = unavailable } = live ?? {}
  const current =
    isFresh(latest?.soc, now) && isFresh(latest?.battery, now) && !reconnecting && !pendingRange

  return (
    <>
      <BatteryLevel
        plot={plot}
        setTarget={props.setTarget}
        soc={latest?.soc}
        schedule={currentSchedule(schedule, now)}
        prediction={current ? prediction : unavailable}
        range={range}
        now={now}
      />

      <History
        plot={plot}
        range={range}
        pendingRange={pendingRange}
        loading={!chart}
        onRangeChange={onRangeChange}
      />

      {cursor && <Tooltip points={plot.points} axis={plot.axis} cursor={cursor} />}
    </>
  )
}

export function Dashboard(props: Props) {
  const { live, chart, range, now, reconnecting, weatherUrl } = props
  const { latest = {}, outages = [], tail } = live ?? {}
  const outage = ongoing(outages)

  const power = powerStatus(latest, now)
  const status = { latest, outage, power, now, reconnecting }

  const points = useMemo(() => mergePoints(chart, tail ?? [], range), [chart, tail, range])
  const end = points.at(-1)?.at ?? power.newest ?? now
  const axis = useMemo(() => timeline(range, end), [range, end])
  const stale = !isFresh({ at: end }, now)

  return (
    <main
      className="mx-auto flex h-[calc(67.5rem+var(--spare))] w-1920 flex-col px-58 pb-48
        font-sans leading-none whitespace-nowrap text-ink tabular-nums
        narrow:h-auto narrow:w-full narrow:max-w-[46rem] narrow:px-32"
    >
      <IncidentBanner {...status} />

      <Readings {...status} />

      <div
        data-two-rows={axis.twoRows}
        className="mt-34 grid min-h-0 flex-1 grid-cols-[1100fr_652fr]
          grid-rows-[minmax(0,1fr)_auto] gap-x-52 narrow:contents"
      >
        <Plots {...props} plot={{ points, axis, outages, stale }} />

        <aside
          className="col-start-2 row-span-2 row-start-1 flex min-h-0 flex-col border-l
            border-line pl-43 narrow:contents"
        >
          <Weather url={weatherUrl} />

          <Totals today={live?.today} slots={chart?.today} stale={stale} end={end} />

          <Footer {...status} />
        </aside>
      </div>
    </main>
  )
}
