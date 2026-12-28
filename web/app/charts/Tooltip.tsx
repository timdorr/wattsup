import { useLayoutEffect, useRef } from 'react'

import type { Channel, Point } from '../../server/db'

import { clock, channels, readingText, slotLabel } from './channels'
import { selected } from './points'
import type { Timeline } from './timeline'

const rows = Object.keys(channels) as Channel[]
const gutter = 8

export interface Cursor {
  at: number
  touch: boolean
  plot: HTMLElement
}

function tooltipPosition(plot: DOMRect, x: number, tip: DOMRect, touch: boolean) {
  const gap = touch ? 32 : 16
  const right = window.innerWidth - tip.width - gutter
  const bottom = window.innerHeight - tip.height - gutter
  const above = plot.top - tip.height - gap
  const below = plot.bottom + gap

  // A finger covers the plot, so prefer the space above or below it.
  let left = x - tip.width / 2
  let top = (plot.top + plot.bottom - tip.height) / 2

  if (touch && above >= gutter) top = above
  else if (touch && below <= bottom) top = below
  else if (x + gap <= right) left = x + gap
  else if (x - gap - tip.width >= gutter) left = x - gap - tip.width
  else top = above >= gutter ? above : below

  return {
    left: Math.max(gutter, Math.min(right, left)),
    top: Math.max(gutter, Math.min(bottom, top)),
  }
}

interface Props {
  points: Point[]
  axis: Timeline
  cursor: Cursor
}

export function Tooltip({ points, axis, cursor }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const point = selected(points, cursor)
  const position = point && axis.position(point.at)
  const { plot, touch } = cursor

  useLayoutEffect(() => {
    function place() {
      const element = ref.current
      if (!element || position === undefined) return

      const box = plot.getBoundingClientRect()
      const x = box.left + (box.width * position) / 100
      const { left, top } = tooltipPosition(box, x, element.getBoundingClientRect(), touch)
      const visible = box.bottom >= 0 && box.top <= window.innerHeight

      element.style.visibility = visible ? 'visible' : 'hidden'
      element.style.transform = `translate(${left}px, ${top}px)`
    }

    place()
    window.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [plot, position, touch])

  if (!point) return null

  return (
    <div
      ref={ref}
      role="tooltip"
      className="pointer-events-none fixed top-0 left-0 z-10 w-[22em]
        max-w-[calc(100vw-16px)] rounded-xl border border-line bg-surface
        p-[0.95em] font-sans text-[clamp(13px,1.1vw,22px)] leading-tight text-ink
        tabular-nums shadow-xl shadow-black/30"
    >
      <div className="font-heading font-bold">{clock.format(point.at)}</div>
      <div className="mt-[0.2em] text-[0.9em] text-muted">{slotLabel(axis.slotMs)}</div>

      <dl className="mt-[0.8em] grid gap-[0.52em]">
        {rows.map((channel) => (
          <div key={channel} className="flex items-baseline justify-between">
            <dt className="flex items-center gap-[0.48em] text-label">
              <span
                className={`size-[0.57em] rounded-full bg-current ${channels[channel].color}`}
              />
              {channels[channel].name}
            </dt>
            <dd className="font-number font-bold">{readingText(channel, point[channel])}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
