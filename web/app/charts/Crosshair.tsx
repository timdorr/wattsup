import { useEffect, type KeyboardEvent, type PointerEvent } from 'react'

import type { Channel } from '../../server/db'

import { clock, channels, readingText, slotLabel } from './channels'
import type { ChartProps } from './Plot'
import { nearest, selected, trendAt } from './points'

const steps: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  Home: -Infinity,
  End: Infinity,
}

interface Props extends Pick<ChartProps, 'points' | 'axis' | 'cursor' | 'onInspect'> {
  label: string
  lines: Channel[]
  y: (value: number) => number
}

export function Crosshair(props: Props) {
  const { label, lines, y, points, axis, cursor, onInspect } = props
  const point = selected(points, cursor)
  const active = point !== undefined

  useEffect(() => {
    if (!active) return

    function outside({ target }: globalThis.PointerEvent) {
      if (!(target instanceof Element && target.closest('[role=slider]'))) onInspect(null)
    }

    function escape({ key }: globalThis.KeyboardEvent) {
      if (key === 'Escape') onInspect(null)
    }

    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [active, onInspect])

  function inspect(event: PointerEvent<HTMLDivElement>) {
    const plot = event.currentTarget
    const touch = event.pointerType !== 'mouse'
    if (!event.isPrimary || (touch && !event.buttons)) return

    const { left, width } = plot.getBoundingClientRect()
    const elapsed = ((event.clientX - left) / width) * (axis.end - axis.start)
    const target = nearest(points, axis.start + elapsed)
    if (target) onInspect({ at: target.at, touch, plot })
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = steps[event.key]
    if (!step) return
    event.preventDefault()

    const from = point ? points.indexOf(point) : step < 0 ? points.length : -1
    const target = points[Math.max(0, Math.min(points.length - 1, from + step))]
    if (target) onInspect({ at: target.at, touch: false, plot: event.currentTarget })
  }

  const text = point && [
    clock.format(point.at),
    slotLabel(axis.slotMs),
    ...lines.map((key) => `${channels[key].name} ${readingText(key, point[key])}`),
  ]

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={axis.start}
      aria-valuemax={axis.end}
      aria-valuenow={point?.at ?? axis.end}
      aria-valuetext={text?.join(', ') ?? 'Use the arrow keys to inspect readings'}
      className="absolute inset-0 cursor-crosshair touch-pan-y touch-pinch-zoom select-none
        focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-home"
      onPointerDown={(event) => {
        if (event.pointerType !== 'mouse') {
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        inspect(event)
      }}
      onPointerMove={inspect}
      onPointerEnter={inspect}
      onPointerCancel={() => onInspect(null)}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') onInspect(null)
      }}
      onKeyDown={keyDown}
      onBlur={(event) => {
        if (cursor?.plot === event.currentTarget && !cursor.touch) onInspect(null)
      }}
    >
      {point && (
        <div
          className="pointer-events-none absolute top-0 h-full w-px bg-ink/70"
          style={{ left: `${axis.position(point.at)}%` }}
        >
          {lines.map((key) => (
            <span
              key={key}
              className={`absolute size-[clamp(8px,0.55vw,14px)] -translate-1/2 rounded-full
                bg-current ring-2 ring-canvas ${channels[key].color}`}
              style={{ top: `${y(key === 'soc' ? trendAt(points, point.at) : point[key])}%` }}
            />
          ))}
        </div>
      )}
    </div>
  )
}
