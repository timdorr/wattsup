import { powerChannels, type PowerChannel, type RecentPower, type Snapshot } from '../model'

import { Icon } from './icons'

const warningMs = 15_000

// The dashboard keeps the last value even when the aligned live frame has
// gone stale. A new SOC or another channel cannot reset a missing meter's age.
export function powerStatus(power: RecentPower, now: number, watchingSince: number) {
  const delayed: PowerChannel[] = []
  let latest: number | null = null

  for (const key of powerChannels) {
    const sample = power[key]
    const at = sample && sample.at <= now ? sample.at : null
    if (at !== null && (latest === null || at > latest)) latest = at

    // Give a channel without its first sample the same startup grace period.
    if (now - (at ?? watchingSince) >= warningMs) delayed.push(key)
  }

  const unavailable = now - (latest ?? watchingSince) >= warningMs
  return { latest, delayed, unavailable }
}

function elapsed(milliseconds: number) {
  const minutes = Math.max(0, Math.floor(milliseconds / 60_000))

  if (minutes < 1) return `${Math.max(0, Math.floor(milliseconds / 1000))} sec`
  if (minutes < 60) return `${minutes} min`
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes / 60) % 24}h`

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export interface StatusProps {
  snapshot: Snapshot
  power: ReturnType<typeof powerStatus>
  now: number
  stale: boolean
  reconnecting: boolean
  clock: Intl.DateTimeFormat
}

function banner({ now, snapshot, power, stale, reconnecting, clock }: StatusProps) {
  const { grid } = snapshot

  if (!stale && grid.state === 'down' && grid.since !== null) {
    return {
      title: 'Grid outage',
      detail: `Since ${clock.format(grid.since)}`,
      duration: elapsed(now - grid.since),
      style: 'bg-outage/15 text-outage',
      icon: 'warning' as const,
    }
  }

  if (!power.delayed.length) return null

  const warning = { style: 'bg-warning/15 text-warning', icon: 'clock' as const }
  if (power.unavailable) {
    const last = power.latest
    return {
      ...warning,
      title: reconnecting ? 'Connection interrupted' : 'Data unavailable',
      detail: last === null ? 'Waiting for readings' : `Last reading ${clock.format(last)}`,
      duration: last === null ? null : `${elapsed(now - last)} ago`,
    }
  }

  const names = power.delayed.map((key) => key[0].toUpperCase() + key.slice(1))
  return {
    ...warning,
    title: 'Data delayed',
    detail: names.join(', '),
    duration: null,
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

export function Footer({ snapshot, now, power, reconnecting }: StatusProps) {
  const { timeZone, reading } = snapshot
  const time = new Intl.DateTimeFormat('en-US', { timeZone, timeStyle: 'medium' })

  let label = 'Live'
  if (reconnecting) label = 'Reconnecting'
  else if (power.unavailable) label = 'Stale'
  else if (power.latest === null) label = 'Waiting'
  else if (power.delayed.length) label = 'Delayed'

  const live = label === 'Live'
  const at = power.unavailable ? now : (reading?.at ?? power.latest ?? now)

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
          ${live ? 'text-battery' : 'text-warning'}`}
      >
        <span className="grid size-24 place-items-center rounded-full bg-current/15">
          <span className="size-12 rounded-full bg-current" />
        </span>
        {label}
      </span>

      <time className="border-l border-line pl-18 text-tick text-label narrow:pl-14 narrow:text-clock">
        {time.format(at)}
      </time>
    </footer>
  )
}
