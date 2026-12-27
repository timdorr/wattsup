import type { ReactNode } from 'react'

import type { Snapshot } from '../model'

import { Crosshair, type CrosshairProps } from './Inspection'
import type { Traces } from './series'
import { TimeAxis, TimeGrid } from './TimeAxis'
import type { Timeline } from './timeline'
import { Trace } from './Trace'

export interface ChartProps {
  snapshot: Snapshot
  axis: Timeline
  traces: Traces
  sidebar: boolean
  stale: boolean
}

interface Props extends ChartProps, CrosshairProps {
  children?: ReactNode
}

// All three plots use the same time scale and insets, except for the
// narrower battery trend in the no-weather sidebar.
export function PlotFrame(props: Props) {
  const { axis, snapshot, traces, series, y, height, stale } = props
  const level = series[0] === 'soc'
  const compact = level && props.sidebar
  const width = compact ? 440 : 1100
  const x = (at: number) => width * axis.position(at)
  const layout = level ? 'mt-18 narrow:mt-28' : 'mt-(--plot-gap) narrow:mt-42'
  const mobileHeight = level ? 'narrow:h-(--level-height)' : 'narrow:h-(--plot-height)'

  // Avoid hiding one endpoint behind the other when the lines converge.
  const [a, b] = series.map((key) => traces[key].tip?.y)
  const overlap = a != null && b != null && Math.abs(y(a) - y(b)) < 18
  const scale = {
    x,
    y,
    width,
    height,
    bucketMs: axis.bucketMs,
    thresholds: snapshot.thresholds,
  }
  const first = level && traces.soc.runs[0]?.[0]

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col font-number text-muted tabular-nums
        narrow:ml-100 narrow:mr-40 narrow:flex-none ${layout} ${compact ? 'ml-76' : 'ml-95'}`}
    >
      <div className={`relative flex-1 narrow:flex-none ${mobileHeight}`}>
        <TimeGrid axis={axis} compact={level} />

        {snapshot.grid.outages.map(({ start, end }) => {
          const left = axis.position(start)
          const span = axis.position(end ?? axis.end) - left
          if (span <= 0) return null

          return (
            <div
              key={start}
              className="absolute h-full border-l-[0.15rem] border-dashed border-outage bg-outage/15"
              style={{ left: `${left * 100}%`, width: `${span * 100}%` }}
            />
          )
        })}

        {props.children}

        <svg aria-hidden="true" className="absolute size-full overflow-visible">
          {series.map((key) => (
            <Trace
              key={key}
              series={key}
              data={traces[key]}
              showTip={!stale && !overlap}
              {...scale}
            />
          ))}

          {first && (
            <circle
              cx={`${axis.position(first.x) * 100}%`}
              cy={`${(y(first.y) * 100) / height}%`}
              className="fill-battery [r:0.28rem] narrow:[r:3px]"
            />
          )}
        </svg>

        <Crosshair series={series} y={y} height={height} />
      </div>

      <TimeAxis axis={axis} compact={compact} />
    </div>
  )
}
