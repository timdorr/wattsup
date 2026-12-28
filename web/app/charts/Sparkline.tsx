import { area, curveMonotoneX, line } from 'd3-shape'

interface Sample {
  at: number
  value: number
}

interface Props {
  points: Sample[]
  color: string
  peak?: number
}

export function Sparkline({ points, color, peak }: Props) {
  if (points.length < 2) return null

  const limit = peak ?? Math.max(...points.map(({ value }) => value))
  if (!limit) return null

  const start = points[0].at
  const span = points[points.length - 1].at - start
  const x = ({ at }: Sample) => (400 * (at - start)) / span
  const y = ({ value }: Sample) => 48 - (46 * value) / limit

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 400 48"
      preserveAspectRatio="none"
      className={`absolute inset-x-0 top-1/2 h-[110%] w-full -translate-y-1/2 narrow:h-[135%] ${color}`}
    >
      <path
        d={area(x, 48, y).curve(curveMonotoneX)(points) ?? undefined}
        fill="currentColor"
        fillOpacity="0.12"
      />
      <path
        d={line(x, y).curve(curveMonotoneX)(points) ?? undefined}
        stroke="currentColor"
        strokeOpacity="0.44"
        vectorEffect="non-scaling-stroke"
        strokeWidth="1.25"
        fill="none"
      />
    </svg>
  )
}
