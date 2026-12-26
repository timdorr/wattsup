import type { Timeline } from './timeline'

interface Props {
  axis: Timeline
  compact?: boolean
}

export function TimeGrid({ axis, compact }: Props) {
  const { ticks, position, boundaries, multiDay } = axis

  return (
    <div aria-hidden="true" className="absolute inset-0">
      {compact && (
        <div className="absolute inset-0 border-y border-line">
          <div className="absolute top-1/2 w-full border-t border-line" />
        </div>
      )}

      {!multiDay &&
        ticks.slice(1, -1).map(({ at }, index) => (
          <div
            key={at}
            className={`absolute h-full border-l border-dashed border-[#223142]
              ${index % 2 === 0 ? 'phone:hidden' : ''}`}
            style={{ left: `${100 * position(at)}%` }}
          />
        ))}

      {boundaries.map((at) => (
        <div
          key={at}
          className="absolute h-full border-l border-line/80"
          style={{ left: `${100 * position(at)}%` }}
        />
      ))}
    </div>
  )
}

export function TimeAxis({ axis, compact }: Props) {
  // The sidebar has space for three labels when the time includes seconds.
  const step = axis.showSeconds ? 3 : 2

  return (
    <div
      data-time-axis=""
      className="mt-13 grid font-number text-caption tabular-nums text-muted
        narrow:mt-22 narrow:text-tick"
    >
      {axis.ticks.map(({ at, label, detail }, index) => {
        const position = axis.position(at)
        let alignment = 'items-center'
        if (compact && position < 0.1) alignment = 'items-start narrow:items-center'
        if (compact && position > 0.9) alignment = 'items-end narrow:items-center'
        if (!compact && axis.showSeconds && position === 1) {
          alignment = 'items-center -translate-x-14 narrow:translate-x-0'
        }

        return (
          <div
            key={at}
            className={`relative w-0 flex-col gap-4 [grid-area:1/1] phone:even:hidden ${alignment}
              ${compact && index % step ? 'hidden narrow:flex' : 'flex'}`}
            style={{ left: `${100 * position}%` }}
          >
            <span>{label}</span>
            {detail && <span className="text-scale">{detail}</span>}
          </div>
        )
      })}
    </div>
  )
}
