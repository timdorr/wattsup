import type { Power } from '../../server/db'
import { channels, direction } from '../charts/channels'
import { gridState, isFresh } from '../freshness'
import { powerColor } from '../thresholds'

import { clock } from './clock'
import { Icon } from './icons'
import type { StatusProps } from './Status'

const wholeWatts = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

interface TileProps {
  channel: keyof Power
  sample?: { value: number; at: number }
  now: number
  grid?: ReturnType<typeof gridState>
  lastDown?: number
}

function Value({ channel, sample, now, grid }: TileProps) {
  if (grid === 'down') return <span className="text-power text-outage">Down</span>

  if (!sample) {
    if (grid) {
      return <span className="text-unknown tracking-[-0.03em] text-warning">Unknown</span>
    }

    return <span className="ml-5 text-missing tracking-[-0.02em] text-muted">N/A</span>
  }

  const color = isFresh(sample, now) ? powerColor(channel, sample.value) : 'text-muted'

  return (
    <span className="flex items-baseline gap-24 narrow:gap-14">
      <span
        className={`text-power transition-colors duration-300 motion-reduce:transition-none ${color}`}
      >
        {(Math.abs(sample.value) / 1000).toFixed(1)}
      </span>
      <span className="font-sans text-unit font-normal tracking-[-0.02em] text-muted">kW</span>
    </span>
  )
}

function Detail({ channel, sample, grid, lastDown }: TileProps) {
  if (grid === 'down') return '0 W detected'

  if (grid === 'unknown' && lastDown) {
    return (
      <span className="text-caption text-warning">
        Last confirmed down {clock.format(lastDown)}
      </span>
    )
  }

  if (!sample) return 'No reading'

  return (
    <span
      className="flex items-baseline gap-14 whitespace-nowrap
        narrow:gap-8 narrow:text-caption max-[350px]:flex-col"
    >
      <span>{direction(channel, sample.value)}</span>

      <span aria-hidden="true" className="text-muted max-[350px]:hidden">
        ·
      </span>

      <span className="font-number text-meta text-muted narrow:text-caption">
        {wholeWatts.format(Math.abs(sample.value))} W
      </span>
    </span>
  )
}

function Tile(props: TileProps) {
  const { channel, sample, now, grid } = props
  const { name, color } = channels[channel]
  const lastReading =
    sample && !isFresh(sample, now) && `Last known reading at ${clock.format(sample.at)}`

  return (
    <section
      className="border-l-[0.1rem] border-line pl-32 first:border-0 first:pl-2
        narrow:pl-28 phone:odd:border-0 phone:odd:pl-0"
    >
      <h2
        className={`flex h-40 items-center gap-14 pb-4
          font-heading text-title font-bold narrow:gap-10
          ${grid === 'down' ? 'text-outage' : color}`}
      >
        <Icon name={channel} className="size-40" />
        {name}

        {lastReading && (
          <span className="text-warning" title={lastReading}>
            <Icon name="clock" className="size-28 narrow:size-26" />
            <span className="sr-only">{lastReading}</span>
          </span>
        )}

        {grid === 'up' && (
          <span className="flex items-center gap-8 text-tick text-reading-green narrow:text-caption">
            <span className="size-10 rounded-full bg-current" />
            Online
          </span>
        )}

        {grid === 'unknown' && sample && (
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

export function Readings({ latest, outage, now }: StatusProps) {
  return (
    <div
      className="grid grid-cols-4 border-b-[0.1rem] border-line p-(--reading-padding)
        phone:grid-cols-2 phone:gap-y-40"
    >
      <Tile channel="solar" sample={latest.solar} now={now} />

      <Tile channel="home" sample={latest.home} now={now} />

      <Tile channel="battery" sample={latest.battery} now={now} />

      <Tile
        channel="grid"
        sample={latest.grid}
        now={now}
        grid={gridState(latest, outage, now)}
        lastDown={outage?.lastDown}
      />
    </div>
  )
}
