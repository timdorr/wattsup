import { useId, useMemo } from 'react'

import type { Bucket, Values } from '../../model'
import type { Thresholds } from '../../thresholds'

import { batteryGradient } from './batteryGradient'
import { trace } from './geometry'

const colors = {
  solar: 'text-solar',
  home: 'text-home',
  battery: 'text-battery',
  grid: 'text-grid',
  soc: 'text-battery',
}

interface TraceProps {
  history: Bucket[]
  series: keyof Values
  x: (at: number) => number
  y: (value: number) => number
  width: number
  height: number
  bucketMs: number
  gapMs: number
  thresholds: Thresholds
  showTip: boolean
}

function BatteryScale({
  id,
  scale,
}: {
  id: string
  scale: ReturnType<typeof batteryGradient>
}) {
  return (
    <linearGradient
      id={id}
      gradientUnits="userSpaceOnUse"
      x1="0"
      x2="0"
      y1={scale.y1}
      y2={scale.y2}
    >
      {scale.stops.map(({ offset, color }) => (
        <stop key={color} offset={offset} className={color} stopColor="currentColor" />
      ))}
    </linearGradient>
  )
}

export function Trace(props: TraceProps) {
  const { history, series, x, y, width, height, bucketMs, gapMs, thresholds, showTip } = props
  const id = useId()
  const gradient = series === 'battery' ? batteryGradient(thresholds, y) : null
  const fade = series === 'solar' || series === 'soc'
  const dense = bucketMs >= 5 * 60_000
  const baseline = gradient ? y(0) : height
  const stroke = gradient ? `url(#${id})` : 'currentColor'

  const { line, fill, spikes, tip } = useMemo(
    () => trace(history, series, x, y, baseline, bucketMs, gapMs),
    [history, series, x, y, baseline, bucketMs, gapMs],
  )

  return (
    <g className={colors[series]}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="overflow-visible"
      >
        {fade && (
          <>
            <defs>
              <linearGradient id={id} x2="0" y2="1">
                <stop stopColor="currentColor" stopOpacity="0.22" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
            </defs>

            <path d={fill} fill={`url(#${id})`} />
          </>
        )}

        {gradient && (
          <>
            <defs>
              <BatteryScale id={id} scale={gradient} />
            </defs>

            <path d={fill} fill={stroke} fillOpacity="0.1" />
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
          <g
            strokeLinecap="round"
            className="stroke-canvas stroke-[0.9rem] narrow:stroke-[9px]"
          >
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
    </g>
  )
}
