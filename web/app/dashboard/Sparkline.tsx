import type { PowerPoint } from '../../model'

import { curve } from './geometry'

interface Props {
  points: PowerPoint[]
  field: Exclude<keyof PowerPoint, 'at'>
  color: string
  peak?: number
}

export function Sparkline({ points, field, color, peak }: Props) {
  if (points.length < 2) return null

  const limit = peak ?? Math.max(...points.map((point) => point[field] ?? 0))
  if (!limit) return null

  const path = points.map((point, index) => {
    const watts = point[field]
    if (watts === null) return null

    return { x: (400 * index) / (points.length - 1), y: 48 - (46 * watts) / limit }
  })
  const { line, fill } = curve(path, 48)

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 400 48"
      preserveAspectRatio="none"
      className={`absolute inset-x-0 top-1/2 h-[110%] narrow:h-[135%] w-full -translate-y-1/2 ${color}`}
    >
      <path d={fill} fill="currentColor" fillOpacity="0.09" />
      <path
        d={line}
        stroke="currentColor"
        strokeOpacity="0.36"
        vectorEffect="non-scaling-stroke"
        strokeWidth="1.25"
        fill="none"
      />
    </svg>
  )
}
