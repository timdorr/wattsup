import { area, curveMonotoneX, line } from 'd3-shape'
import { memo, useId } from 'react'

import type { Channel, Point } from '../../server/db'
import { batteryStops, powerColor } from '../thresholds'

import { channels } from './channels'
import { chargeTrend } from './points'
import type { Timeline } from './timeline'

const heaviest = batteryStops[0]

interface Props {
  channel: Channel
  points: Point[]
  axis: Timeline
  y: (value: number) => number
  showTip: boolean
}

function spikes({ channel, points, axis, y }: Props) {
  if (channel === 'soc') return ''

  let path = ''
  for (const { at, min, max } of points) {
    if (!min || !max || min[channel] === max[channel]) continue
    const low = y(min[channel]).toFixed(3)
    const high = y(max[channel]).toFixed(3)
    path += `M${axis.position(at).toFixed(3)} ${low}V${high}`
  }

  return path
}

// Without the memo every pointer move would build these paths again.
export const Trace = memo(function Trace(props: Props) {
  const { channel, points, axis, y, showTip } = props
  const id = useId()
  const battery = channel === 'battery'
  const filled = battery || channel === 'solar' || channel === 'soc'
  const dense = axis.slotMs >= 5 * 60_000
  const stroke = battery ? `url(#${id})` : 'currentColor'

  const rows = channel === 'soc' ? chargeTrend(points) : points
  const across = (row: Point) => axis.position(row.at)
  const up = (row: Point) => y(row[channel])
  const curve = line(across, up).curve(curveMonotoneX)
  const fill = area(across, battery ? y(0) : 100, up).curve(curveMonotoneX)

  const last = rows.at(-1)
  const tip = last && `M${across(last)} ${up(last)}h0`

  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className={`overflow-visible ${channels[channel].color}`}
    >
      {battery ? (
        <linearGradient
          id={id}
          gradientUnits="userSpaceOnUse"
          x2="0"
          y1={y(heaviest)}
          y2={y(-heaviest)}
        >
          {batteryStops.map((watts) => (
            <stop
              key={watts}
              offset={(heaviest - watts) / (2 * heaviest)}
              className={powerColor('battery', watts)}
              stopColor="currentColor"
            />
          ))}
        </linearGradient>
      ) : (
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      )}

      {filled && (
        <path
          d={fill(rows) ?? undefined}
          fill={`url(#${id})`}
          fillOpacity={battery ? 0.1 : 1}
        />
      )}

      <path
        d={spikes(props)}
        stroke={stroke}
        vectorEffect="non-scaling-stroke"
        className={dense ? 'stroke-1 opacity-30' : 'stroke-[1.2px] opacity-50'}
      />

      <path
        d={curve(rows) ?? undefined}
        fill="none"
        stroke={stroke}
        vectorEffect="non-scaling-stroke"
        className={
          dense
            ? 'stroke-[0.14rem] narrow:stroke-[1.25px]'
            : 'stroke-[0.175rem] narrow:stroke-[1.8px]'
        }
        strokeLinejoin="round"
        strokeLinecap="round"
      />

      {/* Round caps on a zero-length stroke stay circular when the plot stretches. */}
      {showTip && (
        <g strokeLinecap="round">
          <path
            d={tip}
            vectorEffect="non-scaling-stroke"
            className="stroke-canvas stroke-[0.9rem] narrow:stroke-[9px]"
          />
          <path
            d={tip}
            stroke={stroke}
            vectorEffect="non-scaling-stroke"
            className="stroke-[0.66rem] narrow:stroke-[6px]"
          />
        </g>
      )}
    </svg>
  )
})
