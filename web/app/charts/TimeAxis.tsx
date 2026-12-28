import type { Timeline } from './timeline'

export function TimeGrid({ axis }: { axis: Timeline }) {
  const guides = axis.multiDay ? [] : axis.ticks.slice(1, -1)

  return (
    <>
      {guides.map(({ at }, index) => (
        <div
          key={at}
          className={`absolute h-full border-l border-dashed border-guide
            ${index % 2 === 0 ? 'phone:hidden' : ''}`}
          style={{ left: `${axis.position(at)}%` }}
        />
      ))}

      {axis.boundaries.map((at) => (
        <div
          key={at}
          className="absolute h-full border-l border-line/80"
          style={{ left: `${axis.position(at)}%` }}
        />
      ))}
    </>
  )
}

export function TimeAxis({ axis }: { axis: Timeline }) {
  return (
    <div className="mt-13 grid text-caption narrow:mt-22 narrow:text-tick">
      {axis.ticks.map(({ at, label, detail }) => (
        <div
          key={at}
          className={`relative flex w-0 flex-col items-center gap-4 [grid-area:1/1]
            phone:even:hidden
            ${axis.showSeconds && at === axis.end ? '-translate-x-14 narrow:translate-x-0' : ''}`}
          style={{ left: `${axis.position(at)}%` }}
        >
          <span>{label}</span>
          {detail && <span className="text-scale">{detail}</span>}
        </div>
      ))}
    </div>
  )
}
