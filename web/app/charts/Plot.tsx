import { useCallback, type ReactNode } from 'react'

import type { Channel, Outage, Point } from '../../server/db'

import { Crosshair } from './Crosshair'
import { TimeAxis, TimeGrid } from './TimeAxis'
import type { Timeline } from './timeline'
import type { Cursor } from './Tooltip'
import { Trace } from './Trace'

export interface ChartProps {
  points: Point[]
  axis: Timeline
  outages: Outage[]
  stale: boolean
  cursor: Cursor | null
  onInspect(cursor: Cursor | null): void
}

interface FrameProps extends ChartProps {
  label: string
  lines: Channel[]
  low: number
  high: number
  className: string
  children: ReactNode
}

function Frame(props: FrameProps) {
  const { points, axis, outages, stale, lines, low, high } = props

  // Percent from the top edge.
  const y = useCallback((value: number) => (100 * (high - value)) / (high - low), [low, high])

  // Avoid hiding one endpoint behind the other when the lines converge.
  const [a, b] = lines.map((key) => y(points.at(-1)?.[key] ?? NaN))
  const overlap = Math.abs(a - b) < 10

  return (
    <div
      className="ml-95 flex min-h-0 flex-1 flex-col font-number text-muted tabular-nums
        narrow:mr-40 narrow:ml-100 narrow:flex-none"
    >
      <div className={`relative flex-1 narrow:flex-none ${props.className}`}>
        <TimeGrid axis={axis} />

        {outages.map(({ start, end }) => {
          const left = axis.position(start)
          const width = axis.position(end ?? axis.end) - left
          if (width <= 0) return null

          return (
            <div
              key={start}
              className="absolute h-full border-l-[0.15rem] border-dashed border-outage bg-outage/15"
              style={{ left: `${left}%`, width: `${width}%` }}
            />
          )
        })}

        {props.children}

        <svg aria-hidden="true" className="absolute size-full overflow-visible">
          {lines.map((key) => (
            <Trace
              key={key}
              channel={key}
              points={points}
              axis={axis}
              y={y}
              showTip={!stale && !overlap}
            />
          ))}
        </svg>

        <Crosshair {...props} y={y} />
      </div>

      <TimeAxis axis={axis} />
    </div>
  )
}

function limit(points: Point[], signed: boolean) {
  let peak = signed ? 12_000 : 20_000

  for (const point of points) {
    const { min = point, max = point } = point
    peak = signed
      ? Math.max(peak, max.battery, max.grid, -min.battery, -min.grid)
      : Math.max(peak, max.solar, max.home)
  }

  return Math.ceil(peak / 4_000) * 4
}

export function PowerPlot({ signed, ...props }: ChartProps & { signed: boolean }) {
  const kw = limit(props.points, signed)
  const labels = signed ? [`+${kw} kW`, 0, `−${kw}`] : [`${kw} kW`, kw / 2, 0]

  return (
    <Frame
      {...props}
      label={signed ? 'Battery and grid history' : 'Solar and home history'}
      lines={signed ? ['battery', 'grid'] : ['solar', 'home']}
      low={signed ? -1000 * kw : 0}
      high={1000 * kw}
      className="mt-(--plot-gap) narrow:mt-42 narrow:h-(--plot-height)"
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
    </Frame>
  )
}

export function LevelPlot(props: ChartProps) {
  const first = props.points.at(0)
  const levels = props.points.map(({ soc }) => soc)
  const low = Math.min(...levels)
  const high = Math.max(low + 1, ...levels)

  return (
    <Frame
      {...props}
      label="Battery level history"
      lines={['soc']}
      low={low}
      high={high}
      className="mt-18 narrow:mt-28 narrow:h-(--level-height)"
    >
      <div className="absolute inset-0 border-y border-line">
        <div className="absolute top-1/2 w-full border-t border-line" />
      </div>

      {first && (
        <div
          className="absolute w-full"
          style={{ bottom: `${(100 * (first.soc - low)) / (high - low)}%` }}
        >
          <span className="absolute right-full mr-16 -translate-y-1/2 text-scale text-label">
            {Math.round(first.soc)}%
          </span>
          <span
            className="absolute size-[0.56rem] -translate-1/2 rounded-full bg-battery
              narrow:size-[6px]"
            style={{ left: `${props.axis.position(first.at)}%` }}
          />
        </div>
      )}
    </Frame>
  )
}
