import { useLayoutEffect, useRef } from 'react'

import type { Values } from '../../model'

import { readingText, tooltipPosition } from './selection'

const rows = [
  ['solar', 'Solar', 'bg-solar'],
  ['home', 'Home', 'bg-home'],
  ['battery', 'Battery', 'bg-battery'],
  ['grid', 'Grid', 'bg-grid'],
  ['soc', 'Battery level', 'bg-battery'],
] as const

interface Props {
  plot: HTMLElement
  position: number
  touch: boolean
  time: string
  aggregate: string | null
  values: Values
  estimates: Set<keyof Values>
}

export function InspectionTooltip({
  plot,
  position,
  touch,
  time,
  aggregate,
  values,
  estimates,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = ref.current!

    function place() {
      const box = plot.getBoundingClientRect()
      const x = box.left + position * box.width
      const viewport = { width: window.innerWidth, height: window.innerHeight }
      const { left, top } = tooltipPosition(
        box,
        x,
        element.getBoundingClientRect(),
        viewport,
        touch,
      )

      element.style.visibility =
        box.bottom < 0 || box.top > viewport.height ? 'hidden' : 'visible'
      element.style.transform = `translate(${left}px, ${top}px)`
    }

    place()
    window.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [plot, position, touch, aggregate])

  return (
    <div
      ref={ref}
      role="tooltip"
      aria-live="polite"
      aria-atomic="true"
      className="pointer-events-none fixed top-0 left-0 z-10 w-[22em]
        max-w-[calc(100vw-16px)] rounded-xl border border-line bg-[#141e2b]
        p-[0.95em] font-sans text-[clamp(13px,1.1vw,22px)] leading-tight text-ink
        tabular-nums shadow-xl shadow-black/30"
    >
      <div className="font-heading font-bold">{time}</div>
      {aggregate && <div className="mt-[0.2em] text-[0.9em] text-muted">{aggregate}</div>}

      <dl className="mt-[0.8em] grid gap-[0.52em]">
        {rows.map(([key, label, color]) => (
          <div key={key} className="flex items-baseline justify-between">
            <dt className="flex items-center gap-[0.48em] text-label">
              <span className={`size-[0.57em] rounded-full ${color}`} />
              {label}
            </dt>
            <dd className="font-number font-bold">
              {estimates.has(key) && <span className="text-muted">≈ </span>}
              {values[key] === null ? (
                <span aria-label="No reading">–</span>
              ) : (
                readingText(key, values[key])
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
