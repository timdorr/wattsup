import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

interface Props {
  sidebar: boolean
  centered?: boolean
  label: string
  children: ReactNode
  rows: Array<readonly [string, string] | false | null | undefined>
  note?: string
  className: string
}

// A phone may have been scrolled until the heading is just above the fold.
function reveal(tooltip: HTMLDivElement | null) {
  tooltip?.scrollIntoView({ block: 'nearest' })
}

export function BatteryDetails(props: Props) {
  const { sidebar, centered, label, children, rows, note, className } = props
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return

    function dismiss(event: PointerEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }

    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }

    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)

    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  // The sidebar and mobile layouts share the full width of the heading.
  const align = centered ? 'left-1/2 -translate-x-1/2 narrow:translate-x-0' : 'right-0'
  const position = sidebar ? 'left-0 top-full w-full' : `bottom-full w-568 ${align}`

  return (
    <div
      ref={container}
      className={className}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setOpen(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setOpen(false)
      }}
    >
      <button
        type="button"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) setOpen(true)
        }}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        className="flex h-full cursor-help items-center gap-10 rounded-sm
          focus-visible:outline-2 focus-visible:outline-home"
      >
        {children}
      </button>

      {open && (
        <div
          id={id}
          role="tooltip"
          ref={reveal}
          className={`absolute z-20 rounded-xl border border-line bg-surface p-22
            text-scale leading-tight whitespace-normal text-label shadow-xl
            narrow:top-full narrow:bottom-auto narrow:left-0 narrow:w-full narrow:text-meta
            ${position}`}
        >
          <dl className="grid gap-12">
            {rows.map(
              (row) =>
                row && (
                  <div key={row[0]} className="flex justify-between gap-16">
                    <dt>{row[0]}</dt>
                    <dd className="shrink-0 font-bold text-ink">{row[1]}</dd>
                  </div>
                ),
            )}
          </dl>

          {note && <p className="mt-16 leading-snug text-muted">{note}</p>}
        </div>
      )}
    </div>
  )
}
