import type { ReactNode } from 'react'

import type { Grid } from '../../model'

import { TimeAxis, TimeGrid } from './TimeAxis'
import type { Timeline } from './timeline'

interface Props {
  axis: Timeline
  outages: Grid['outages']
  level?: boolean
  sidebar?: boolean
  children: ReactNode
}

function OutageBands({ axis, outages }: Pick<Props, 'axis' | 'outages'>) {
  const { position, end } = axis

  return (
    <>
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

// Give the three plots the same inset for their vertical labels. Only the
// no-weather sidebar needs a narrower axis with fewer time labels.
export function PlotFrame({ axis, outages, level, sidebar, children }: Props) {
  const layout = level ? 'mt-18 narrow:mt-28' : 'mt-(--plot-gap) narrow:mt-42'
  const height = level ? 'narrow:h-(--level-height)' : 'narrow:h-(--plot-height)'

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col font-number text-muted tabular-nums
      narrow:ml-100 narrow:mr-40 narrow:flex-none ${layout} ${sidebar ? 'ml-76' : 'ml-95'}`}
    >
      <div className={`relative flex-1 narrow:flex-none ${height}`}>
        <TimeGrid axis={axis} compact={level} />
        <OutageBands axis={axis} outages={outages} />

        {children}
      </div>

      <TimeAxis axis={axis} compact={sidebar} />
    </div>
  )
}
