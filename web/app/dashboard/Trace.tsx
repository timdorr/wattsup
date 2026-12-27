import { useId } from 'react'

import type { Values } from '../model'
import { powerColor, type Thresholds } from '../thresholds'

import { trace } from './geometry'
import type { Series } from './series'

const colors = {
  solar: 'text-solar',
  home: 'text-home',
  battery: 'text-battery',
  grid: 'text-grid',
  soc: 'text-battery',
}

function batteryGradient(thresholds: Thresholds, y: (watts: number) => number) {
  const [discharging, heavyDischarge] = thresholds.dischargingW
  const [charging, heavyCharge] = thresholds.chargingW

  // The scale may clip either end. Keep the gradient endpoints at the real
  // thresholds even outside the viewBox so the same watts always match.
  const y1 = y(heavyDischarge)
  const y2 = y(-heavyCharge)
  const levels = [
    heavyDischarge,
    discharging,
    discharging / 4,
    0,
    -charging / 4,
    -charging,
    -heavyCharge,
  ]

  const stops = levels.map((watts) => ({
    offset: (y(watts) - y1) / (y2 - y1),
    color: powerColor('Battery', watts, thresholds),
  }))

  return { y1, y2, stops }
}

interface TraceProps {
  data: Series
  series: keyof Values
  x: (at: number) => number
  y: (value: number) => number
  width: number
  height: number
  bucketMs: number
  thresholds: Thresholds
  showTip: boolean
}

export function Trace(props: TraceProps) {
  const { data, series, x, y, width, height, bucketMs, thresholds, showTip } = props
  const id = useId()
  const gradient = series === 'battery' ? batteryGradient(thresholds, y) : null
  const fade = series === 'solar' || series === 'soc'
  const dense = bucketMs >= 5 * 60_000
  const baseline = gradient ? y(0) : height
  const stroke = gradient ? `url(#${id})` : 'currentColor'

  const { line, fill, spikes, tip } = trace(data, x, y, baseline)

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className={`overflow-visible ${colors[series]}`}
    >
      {(fade || gradient) && (
        <>
          <linearGradient
            id={id}
            gradientUnits={gradient ? 'userSpaceOnUse' : 'objectBoundingBox'}
            x2="0"
            y1={gradient?.y1}
            y2={gradient?.y2 ?? 1}
          >
            {gradient ? (
              gradient.stops.map(({ offset, color }) => (
                <stop key={color} offset={offset} className={color} stopColor="currentColor" />
              ))
            ) : (
              <>
                <stop stopColor="currentColor" stopOpacity="0.22" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </>
            )}
          </linearGradient>

          <path d={fill} fill={`url(#${id})`} fillOpacity={gradient ? 0.1 : 1} />
        </>
      )}

      {spikes && (
        <path
          d={spikes}
          stroke={stroke}
          vectorEffect="non-scaling-stroke"
          className={dense ? 'stroke-1 opacity-30' : 'stroke-[1.2px] opacity-50'}
        />
      )}

      <path
        d={line}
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

      {/* Round caps on a zero-length stroke keep the endpoint circular
          under nonuniform scaling and sample the line's gradient at its y. */}
      {showTip && tip && (
        <g strokeLinecap="round" className="stroke-canvas stroke-[0.9rem] narrow:stroke-[9px]">
          <path d={`M${tip.x} ${tip.y}h0`} vectorEffect="non-scaling-stroke" />
          <path
            d={`M${tip.x} ${tip.y}h0`}
            stroke={stroke}
            vectorEffect="non-scaling-stroke"
            className="stroke-[0.66rem] narrow:stroke-[6px]"
          />
        </g>
      )}
    </svg>
  )
}
