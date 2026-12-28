import type { Latest, Outage } from '../../server/db'
import { channels } from '../charts/channels'
import { gridState, isFresh } from '../freshness'
import { timeZone } from '../time'

import { clock } from './clock'
import { Icon } from './icons'

const meters = ['solar', 'home', 'battery', 'grid'] as const

export function powerStatus(latest: Latest, now: number) {
  const times = meters.flatMap((channel) => latest[channel]?.at ?? [])
  const delayed = meters.filter((channel) => !isFresh(latest[channel], now))

  return {
    newest: times.length ? Math.max(...times) : null,
    delayed,
    unavailable: delayed.length === meters.length,
  }
}

function elapsed(milliseconds: number) {
  const minutes = Math.floor(milliseconds / 60_000)
  const hours = Math.floor(minutes / 60)

  if (minutes < 1) return `${Math.floor(milliseconds / 1000)} sec`
  if (hours < 1) return `${minutes} min`
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

export interface StatusProps {
  latest: Latest
  outage: Outage | null
  power: ReturnType<typeof powerStatus>
  now: number
  reconnecting: boolean
}

function banner({ latest, outage, power, now, reconnecting }: StatusProps) {
  if (outage && gridState(latest, outage, now) === 'down') {
    return {
      title: 'Grid outage',
      detail: `Since ${clock.format(outage.start)}`,
      duration: elapsed(now - outage.start),
      style: 'bg-outage/15 text-outage',
      icon: 'warning' as const,
    }
  }

  const { newest, delayed, unavailable } = power
  if (!delayed.length) return null

  const warning = { style: 'bg-warning/15 text-warning', icon: 'clock' as const }
  if (!unavailable) {
    const detail = delayed.map((channel) => channels[channel].name).join(', ')
    return { ...warning, title: 'Data delayed', detail, duration: null }
  }

  return {
    ...warning,
    title: reconnecting && newest !== null ? 'Connection interrupted' : 'Data unavailable',
    detail: newest === null ? 'Waiting for readings' : `Last reading ${clock.format(newest)}`,
    duration: newest === null ? null : `${elapsed(now - newest)} ago`,
  }
}

export function IncidentBanner(props: StatusProps) {
  const notice = banner(props)
  if (!notice) return null

  return (
    <div
      role="status"
      className={`-mx-58 flex h-76 shrink-0 items-center justify-center gap-24 border-b-2
        narrow:order-first narrow:-mx-32 narrow:h-auto narrow:flex-wrap narrow:gap-y-12 narrow:py-24
        ${notice.style}`}
    >
      <strong
        className="flex items-center gap-18 text-banner tracking-tight
          narrow:w-full narrow:justify-center"
      >
        <Icon name={notice.icon} className="size-46" />
        {notice.title}
      </strong>

      <span className="text-meta text-ink">{notice.detail}</span>

      {notice.duration && (
        <span className="flex items-center gap-20 font-heading text-meta font-bold">
          <span className="size-7 rounded-full bg-current" />
          {notice.duration}
        </span>
      )}
    </div>
  )
}

const time = new Intl.DateTimeFormat('en-US', { timeZone, timeStyle: 'medium' })

export function Footer({ power, now, reconnecting }: StatusProps) {
  const { newest, delayed, unavailable } = power

  let label = 'Live'
  if (reconnecting) label = 'Reconnecting'
  else if (newest === null) label = 'Waiting'
  else if (unavailable) label = 'Stale'
  else if (delayed.length) label = 'Delayed'

  return (
    <footer
      className="mt-23 flex h-52 shrink-0 items-center gap-18 border-t border-line pt-20
        narrow:order-first narrow:mt-0 narrow:h-112 narrow:gap-14
        narrow:border-t-0 narrow:border-b narrow:pt-0"
    >
      <h1
        className="mr-auto flex items-center gap-10 font-heading text-legend font-bold
          tracking-[-0.04em] narrow:text-brand"
      >
        <svg
          aria-hidden="true"
          className="h-36 w-30 fill-solar narrow:h-44 narrow:w-38"
          viewBox="0 0 50 57"
        >
          <path d="M24 0h24L33 19h17L11 57l9-26H0Z" />
        </svg>
        <span className={reconnecting ? 'max-[350px]:sr-only' : undefined}>WattsUp</span>
      </h1>

      <span
        className={`flex items-center gap-8 font-heading text-caption font-bold
          ${label === 'Live' ? 'text-battery' : 'text-warning'}`}
      >
        <span className="grid size-24 place-items-center rounded-full bg-current/15">
          <span className="size-12 rounded-full bg-current" />
        </span>
        {label}
      </span>

      <time className="border-l border-line pl-18 text-tick text-label narrow:pl-14 narrow:text-clock">
        {time.format(unavailable || newest === null ? now : newest)}
      </time>
    </footer>
  )
}
