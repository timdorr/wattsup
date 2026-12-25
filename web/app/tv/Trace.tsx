import type { Bucket, Values } from '../../model'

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
  height: number
  showTip: boolean
}

export function Trace({ history, series, x, y, height, showTip }: TraceProps) {
  const { line, fill, spikes, tip } = trace(history, series, x, y, height)
  const area = series === 'solar' || series === 'soc'

  return (
    <g className={colors[series]}>
      {area && (
        <>
          <defs>
            <linearGradient id={series} x2="0" y2="1" gradientUnits="objectBoundingBox">
              <stop stopColor="currentColor" stopOpacity="0.22" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>

          <path d={fill} fill={`url(#${series})`} />
        </>
      )}

      <path
        d={line + spikes}
        fill="none"
        stroke="currentColor"
        strokeWidth={area ? 4.7 : 4.3}
        strokeLinejoin="round"
        strokeLinecap="round"
      />

      {showTip && tip && (
        <circle
          {...tip}
          r="8.3"
          fill="currentColor"
          className="stroke-canvas"
          strokeWidth="3.2"
        />
      )}
    </g>
  )
}
