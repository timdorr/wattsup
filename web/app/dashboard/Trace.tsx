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
  width: number
  height: number
  bucketMs: number
  showTip: boolean
}

export function Trace({ history, series, x, y, width, height, bucketMs, showTip }: TraceProps) {
  const { line, fill, spikes, tip } = trace(history, series, x, y, height, bucketMs)
  const area = series === 'solar' || series === 'soc'

  return (
    <g className={colors[series]}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="overflow-visible"
      >
        {area && (
          <>
            <defs>
              <linearGradient id={series} x2="0" y2="1">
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
          vectorEffect="non-scaling-stroke"
          className={
            area
              ? 'stroke-[0.294rem] narrow:stroke-[2.5px]'
              : 'stroke-[0.269rem] narrow:stroke-[2px]'
          }
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>

      {showTip && tip && (
        <circle
          cx={`${(100 * tip.cx) / width}%`}
          cy={`${(100 * tip.cy) / height}%`}
          fill="currentColor"
          className="[r:0.52rem] stroke-canvas stroke-[0.2rem] narrow:[r:4px] narrow:stroke-[1.5px]"
        />
      )}
    </g>
  )
}
