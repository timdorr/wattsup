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

function lineStyle(dense: boolean, area: boolean) {
  if (dense) return 'stroke-[0.17rem] narrow:stroke-[1.35px]'
  if (area) return 'stroke-[0.294rem] narrow:stroke-[2.5px]'
  return 'stroke-[0.269rem] narrow:stroke-[2px]'
}

export function Trace({ history, series, x, y, width, height, bucketMs, showTip }: TraceProps) {
  const { line, fill, spikes, tip } = trace(history, series, x, y, height, bucketMs)
  const area = series === 'solar' || series === 'soc'
  const dense = bucketMs >= 5 * 60_000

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

        {/* At long intervals, full-width extrema can obscure the other series. */}
        {spikes && (
          <path
            d={spikes}
            stroke="currentColor"
            vectorEffect="non-scaling-stroke"
            className={dense ? 'stroke-1 opacity-35' : 'stroke-[1.5px] opacity-65'}
          />
        )}

        <path
          d={line}
          fill="none"
          stroke="currentColor"
          vectorEffect="non-scaling-stroke"
          className={lineStyle(dense, area)}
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
