import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'

import type { Bucket, Values } from '../../model'
import { rangeSpec, type RangeKey } from '../../ranges'

import { interpolatedValue } from './geometry'
import { InspectionTooltip } from './InspectionTooltip'
import {
  bucketAt,
  cursorReadings,
  readingText,
  representativeTime,
  stepBucket,
  timeAt,
} from './selection'
import { hasReading, type Traces } from './series'
import { useObservation } from './useObservation'

interface Selection {
  target: number
  at: number
  bucket: Bucket | null
  plot: HTMLElement
  touch: boolean
}

interface InspectionProps {
  history: Bucket[]
  end: number
  range: RangeKey
  timeZone: string
  traces: Traces
  children: ReactNode
}

interface Cursor {
  at: number
  values: Values
  level: number | null
  estimates: Set<keyof Values>
  time: string
  aggregate: string | null
}

interface Controls {
  history: Bucket[]
  end: number
  windowMs: number
  bucketMs: number
  selection: Selection | null
  cursor: Cursor | null
  select: (point: Selection | null) => void
}

const Context = createContext<Controls | null>(null)

const colors = {
  solar: 'bg-solar',
  home: 'bg-home',
  battery: 'bg-battery',
  grid: 'bg-grid',
  soc: 'bg-battery',
}

function intervalLabel(ms: number) {
  const interval = ms < 60_000 ? ms / 1000 + ' sec' : ms / 60_000 + ' min'
  return interval + ' bucket · last values'
}

export function Inspection({
  history,
  end,
  range,
  timeZone,
  traces,
  children,
}: InspectionProps) {
  const { windowMs, bucketMs } = rangeSpec(range)
  const start = end - windowMs
  const [picked, select] = useState<Selection | null>(null)
  const selection = picked && picked.target >= start ? picked : null
  const exact = useObservation(range, selection?.target)
  const active = selection !== null

  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'short',
      }),
    [timeZone],
  )

  useEffect(() => {
    if (!active) return

    function outside(event: globalThis.PointerEvent) {
      if (event.target instanceof Element && event.target.closest('[data-inspection]')) return
      select(null)
    }

    function escape(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') select(null)
    }

    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [active])

  // The point stores its own observation time so that new live frames
  // cannot change a selection at the right edge of the chart.
  let cursor: Cursor | null = null
  if (selection) {
    const { target, bucket } = selection
    const useBucket = exact === undefined && bucket !== null && hasReading(bucket)
    const at = useBucket ? selection.at : (exact?.at ?? target)

    cursor = {
      at,
      ...cursorReadings(useBucket ? bucket : (exact ?? null), traces, at),
      // The dot follows the trend. The tooltip retains the measured percentage.
      level: interpolatedValue(traces.soc, at),
      time: clock.format(at),
      aggregate: useBucket ? intervalLabel(bucketMs) : null,
    }
  }

  return (
    <Context.Provider value={{ history, end, windowMs, bucketMs, selection, cursor, select }}>
      {children}

      {cursor && selection && (
        <InspectionTooltip
          {...cursor}
          plot={selection.plot}
          touch={selection.touch}
          position={(cursor.at - start) / windowMs}
        />
      )}
    </Context.Provider>
  )
}

interface CrosshairProps {
  series: [keyof typeof labels, ...(keyof Values)[]]
  x: (at: number) => number
  y: (value: number) => number
  width: number
  height: number
}

const labels = {
  solar: 'Solar and home history',
  battery: 'Battery and grid history',
  soc: 'Battery level history',
}

export function Crosshair({ series, x, y, width, height }: CrosshairProps) {
  const { history, end, windowMs, bucketMs, selection, cursor, select } = useContext(Context)!
  const start = end - windowMs
  const frame = useRef<number | undefined>(undefined)
  const label = labels[series[0]]

  function cancelMove() {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
  }

  useEffect(() => cancelMove, [])

  function point(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary) return
    const touch = event.pointerType !== 'mouse'
    if (touch && !event.buttons) return

    const { currentTarget: plot, clientX } = event
    cancelMove()
    frame.current = requestAnimationFrame(() => {
      const { left, width: plotWidth } = plot.getBoundingClientRect()
      const position = ((clientX - left) / plotWidth) * width
      const target = timeAt(position, start, end, x)
      const bucket = bucketAt(history, target, bucketMs)
      const at =
        bucket && hasReading(bucket) ? representativeTime(bucket, end, bucketMs) : target

      select({ target, at, bucket, plot, touch })
    })
  }

  function dismiss() {
    cancelMove()
    select(null)
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const { key } = event
    if (key === 'Escape') return dismiss()

    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
    event.preventDefault()
    cancelMove()

    const from = key === 'Home' || key === 'End' ? undefined : selection?.bucket?.at
    const direction = key === 'ArrowLeft' || key === 'End' ? -1 : 1
    const bucket = stepBucket(history, from, direction)
    if (!bucket) return

    const at = representativeTime(bucket, end, bucketMs)
    select({
      target: at,
      at,
      bucket,
      plot: event.currentTarget,
      touch: false,
    })
  }

  const text =
    cursor &&
    [
      cursor.time,
      cursor.aggregate,
      ...series.map((key) => {
        const label = key === 'soc' ? 'Battery level' : key
        const prefix = cursor.estimates.has(key) ? ' approximately ' : ' '
        return label + prefix + readingText(key, cursor.values[key])
      }),
    ]
      .filter(Boolean)
      .join(', ')

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={start}
      aria-valuemax={end}
      aria-valuenow={cursor?.at ?? end}
      aria-valuetext={text ?? 'Use the arrow keys to inspect readings'}
      data-inspection=""
      className="absolute inset-0 cursor-crosshair touch-pan-y touch-pinch-zoom select-none
        focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-home"
      onPointerDown={(event) => {
        if (event.pointerType !== 'mouse') {
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        point(event)
      }}
      onPointerMove={point}
      onPointerEnter={point}
      onPointerCancel={dismiss}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') dismiss()
      }}
      onKeyDown={keyDown}
      onBlur={() => {
        if (!selection?.touch) dismiss()
      }}
    >
      {cursor && (
        <div
          data-crosshair=""
          className="pointer-events-none absolute top-0 h-full w-px bg-ink/70"
          style={{ left: (x(cursor.at) * 100) / width + '%' }}
        >
          {series.map((key) => {
            const value =
              key === 'soc' ? (cursor.level ?? cursor.values.soc) : cursor.values[key]
            if (value == null) return null

            return (
              <span
                key={key}
                className={`absolute size-[clamp(8px,0.55vw,14px)] -translate-1/2
                  rounded-full ring-2 ring-canvas ${colors[key]}`}
                style={{ top: (y(value) * 100) / height + '%' }}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
