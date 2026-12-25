import type { Snapshot } from '../../model'

import { Icon } from './icons'

function elapsed(milliseconds: number) {
  const minutes = Math.max(0, Math.floor(milliseconds / 60_000))

  if (minutes < 1) return `${Math.max(0, Math.floor(milliseconds / 1000))} sec`
  if (minutes < 60) return `${minutes} min`
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes / 60) % 24}h`

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

interface HeaderProps {
  snapshot: Snapshot
  now: number
  stale: boolean
  reconnecting: boolean
  clock: Intl.DateTimeFormat
}

function banner({ now, snapshot, stale, reconnecting, clock }: HeaderProps) {
  const { grid, reading } = snapshot
  const last = reading?.at ?? grid.lastGood

  if (stale || (reconnecting && grid.state !== 'down')) {
    return {
      title: reconnecting ? 'Reconnecting' : 'Data unavailable',
      detail: last === null ? 'Waiting for readings' : `Last reading ${clock.format(last)}`,
      duration: last === null ? null : `${elapsed(now - last)} ago`,
      style: 'bg-[#36291e] text-warning',
      icon: 'clock' as const,
    }
  }

  if (grid.state === 'down' && grid.since !== null) {
    return {
      title: 'Grid outage',
      detail: `Since ${clock.format(grid.since)}`,
      duration: elapsed(now - grid.since),
      style: 'bg-[#391e27] text-outage',
      icon: 'warning' as const,
    }
  }

  return null
}

export function Header(props: HeaderProps) {
  const { snapshot, now, stale, reconnecting } = props
  const { demo, reading, timeZone } = snapshot

  const notice = banner(props)
  const reconnectingDuringOutage = reconnecting && !stale && snapshot.grid.state === 'down'

  const sampleTime = stale ? now : reading?.at
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeStyle: 'medium',
  })

  const style = notice
    ? `-mx-64 border-b-[0.2rem] px-64 narrow:-mx-32 narrow:px-32 narrow:pt-32 ${notice.style}`
    : 'border-b-[0.1rem] border-line'

  return (
    <header
      className={`flex min-h-112 items-center pt-16 narrow:flex-wrap narrow:pt-0 ${style}`}
    >
      <h1
        className="flex items-center gap-13 narrow:gap-8
          font-heading text-brand font-bold tracking-[-0.04em] text-ink"
      >
        <svg
          aria-hidden="true"
          className="h-57 w-50 narrow:h-44 narrow:w-38 fill-solar"
          viewBox="0 0 50 57"
        >
          <path d="M24 0h24L33 19h17L11 57l9-26H0Z" />
        </svg>
        WattsUp
      </h1>

      {demo && (
        <span
          className={`ml-32 rounded-lg px-18 py-9 narrow:ml-12 narrow:px-10
            text-badge font-bold tracking-[0.08em] uppercase
            ${notice ? 'bg-white/10 text-label' : 'bg-[#273343] text-muted'}`}
        >
          Demo
        </span>
      )}

      {notice ? (
        <div
          role="status"
          className="ml-90 flex items-center gap-20 whitespace-nowrap
            narrow:order-last narrow:mx-auto narrow:w-full narrow:flex-wrap narrow:justify-center
            narrow:gap-x-16 narrow:gap-y-10 narrow:mb-24 narrow:mt-18"
        >
          <strong
            className="flex items-center gap-20 text-banner tracking-tight
              narrow:w-full narrow:justify-center"
          >
            <Icon name={notice.icon} className="size-48" />
            {notice.title}
          </strong>

          <span className="ml-22 text-meta text-ink narrow:ml-0">{notice.detail}</span>

          {notice.duration && (
            <span className="flex items-center gap-20 font-heading text-meta font-bold">
              <span className="size-7 rounded-full bg-current" />
              {notice.duration}
            </span>
          )}

          {reconnectingDuringOutage && (
            <span className="text-legend text-warning">Reconnecting</span>
          )}
        </div>
      ) : (
        <span
          className="ml-auto mr-32 flex items-center gap-24 narrow:mr-14 narrow:gap-8
            font-heading text-meta font-bold text-battery"
        >
          <span className="grid size-30 place-items-center rounded-full bg-[#163730]">
            <span className="size-15 rounded-full bg-current" />
          </span>
          Live
        </span>
      )}

      <time
        className={`w-294 shrink-0 border-l-[0.1rem] border-line
          text-right font-number text-clock text-ink tabular-nums
          narrow:w-auto narrow:pl-12 ${notice ? 'ml-auto border-ink/25' : ''}`}
      >
        {time.format(sampleTime)}
      </time>
    </header>
  )
}
