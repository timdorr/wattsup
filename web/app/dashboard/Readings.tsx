import { powerHoldMs, type PowerChannel, type Snapshot } from '../../model'
import { powerColor, type Thresholds } from '../../thresholds'

import { Icon } from './icons'

const colors = {
  Solar: 'text-solar',
  Home: 'text-home',
  Battery: 'text-battery',
  Grid: 'text-grid',
}

const wholeWatts = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

type Channel = keyof typeof colors

function direction(name: Channel, watts: number) {
  if (!watts) return 'Idle'

  switch (name) {
    case 'Solar':
      return 'Generating'
    case 'Home':
      return 'Consuming'
    case 'Battery':
      return watts > 0 ? 'Discharging' : 'Charging'
    case 'Grid':
      return watts > 0 ? 'Importing' : 'Exporting'
  }
}

function lastValue(name: Channel, watts: number | null) {
  if (watts === null) return 'No reading'

  let label = 'Last'
  if (watts !== 0 && name === 'Battery') label += watts > 0 ? ' discharge' : ' charge'
  if (watts !== 0 && name === 'Grid') label += watts > 0 ? ' import' : ' export'

  return `${label} ${kilowatts(watts)} kW`
}

function kilowatts(watts: number) {
  return (Math.abs(watts) / 1000).toFixed(1)
}

interface TileProps {
  name: Channel
  thresholds: Thresholds
  watts: number | null
  stale: boolean
  down?: boolean
  unknown?: boolean
  online?: boolean
  lastDown?: string | null
  backup?: boolean
}

function Value({ watts, down, unknown, stale, name, thresholds }: TileProps) {
  if (down) return <span className="text-power text-outage">Down</span>

  if (watts === null || stale) {
    if (unknown) {
      return <span className="text-unknown tracking-[-0.03em] text-warning">Unknown</span>
    }

    return <span className="ml-5 text-missing tracking-[-0.02em] text-muted">N/A</span>
  }

  return (
    <span className="flex items-baseline gap-24 narrow:gap-14">
      <span
        className={`text-power transition-colors duration-300 motion-reduce:transition-none
          ${powerColor(name, watts, thresholds)}`}
      >
        {kilowatts(watts)}
      </span>
      <span className="font-sans text-unit font-normal tracking-[-0.02em] text-muted">kW</span>
    </span>
  )
}

function Detail({ name, watts, stale, down, unknown, backup, lastDown }: TileProps) {
  if (down && backup) return <strong className="font-heading text-ink">On backup</strong>
  if (down) return 'Grid outage'

  if (unknown && lastDown) {
    return <span className="text-caption text-warning">Last confirmed down {lastDown}</span>
  }

  if (stale)
    return <span className="text-muted narrow:text-meta">{lastValue(name, watts)}</span>
  if (watts === null) return 'No reading'

  return (
    <span
      className="flex items-baseline gap-14 whitespace-nowrap
        narrow:gap-8 narrow:text-caption max-[350px]:flex-col"
    >
      <span>{direction(name, watts)}</span>

      <span aria-hidden="true" className="text-muted max-[350px]:hidden">
        ·
      </span>

      <span className="font-number text-meta text-muted narrow:text-caption">
        {wholeWatts.format(Math.abs(watts))} W
      </span>
    </span>
  )
}

function Tile(props: TileProps) {
  const { name, watts, down, unknown, stale } = props
  const showUnknown = unknown && !stale && watts !== null

  return (
    <section
      className="border-l-[0.1rem] border-line pl-32 first:border-0 first:pl-2
        narrow:pl-28 phone:odd:border-0 phone:odd:pl-0"
    >
      <h2
        className={`flex h-40 items-center gap-14 pb-4
          font-heading text-title font-bold narrow:gap-10
          ${down ? 'text-outage' : colors[name]}`}
      >
        <Icon name={name} className="size-40" />
        {name}

        {props.online && (
          <span className="flex items-center gap-8 text-tick text-reading-green narrow:text-caption">
            <span className="size-10 rounded-full bg-current" />
            Online
          </span>
        )}

        {showUnknown && (
          <span className="text-legend text-warning narrow:text-caption">Unknown</span>
        )}
      </h2>

      <div
        className="-ml-5 flex h-116 items-center pb-15 narrow:h-128 narrow:pb-5
          font-number font-bold tabular-nums tracking-[-0.25rem] narrow:tracking-[-1.5px]"
      >
        <Value {...props} />
      </div>

      <div
        className="flex h-36 items-center whitespace-nowrap pt-6 narrow:pt-0
          text-detail tracking-[-0.008em] text-label
          narrow:h-auto narrow:min-h-40 narrow:whitespace-normal narrow:leading-tight"
      >
        <Detail {...props} />
      </div>
    </section>
  )
}

export function Readings({
  snapshot,
  now,
  stale,
  clock,
}: {
  snapshot: Snapshot
  now: number
  stale: boolean
  clock: Intl.DateTimeFormat
}) {
  const { grid, reading, thresholds, recentPower } = snapshot
  const shared = { stale, thresholds }
  const lastDown = grid.lastDown !== null ? clock.format(grid.lastDown) : null

  function watts(key: PowerChannel) {
    // During a site failure the tiles show labeled last readings instead.
    if (stale) return reading?.[key] ?? null

    const sample = recentPower[key]
    if (!sample || now - sample.at > powerHoldMs || sample.at > now) return null
    if (key === 'grid' && grid.since !== null && sample.at < grid.since) return null

    return sample.watts
  }

  return (
    <div
      className="grid grid-cols-4 border-b-[0.1rem] border-line p-(--reading-padding)
        phone:grid-cols-2 phone:gap-y-40"
    >
      <Tile name="Solar" watts={watts('solar')} {...shared} />

      <Tile name="Home" watts={watts('home')} {...shared} />

      <Tile name="Battery" watts={watts('battery')} {...shared} />

      <Tile
        name="Grid"
        watts={watts('grid')}
        {...shared}
        online={!stale && grid.state === 'up'}
        down={!stale && grid.state === 'down'}
        unknown={stale || grid.state === 'unknown'}
        lastDown={grid.since === null ? null : lastDown}
        backup={grid.backup}
      />
    </div>
  )
}
