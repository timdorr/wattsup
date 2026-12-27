import type { ChargingSchedule, Overnight } from '../model'

import { BatteryDetails } from './BatteryDetails'
import { Icon } from './icons'

// The boundaries are already site-local wall times, including on DST changes.
function wallTime(minute: number) {
  const hour = Math.floor(minute / 60)
  const minutes = minute % 60
  const suffix = minutes ? ':' + String(minutes).padStart(2, '0') : ''

  return `${hour % 12 || 12}${suffix} ${hour < 12 ? 'AM' : 'PM'}`
}

export function chargingHours(schedule: ChargingSchedule) {
  return wallTime(schedule.startMinute) + ' – ' + wallTime(schedule.endMinute)
}

const messages = {
  unavailable: ['N/A', 'No valid overnight schedule is available.'],
  stale: ['Stale', 'The overnight schedule has not been read recently.'],
  uncertain: ['Uncertain', 'Waiting for consistent schedule readings from the inverters.'],
}

interface Props {
  overnight: Overnight
  clock: Intl.DateTimeFormat
  sidebar: boolean
}

export function OvernightTarget({ overnight, clock, sidebar }: Props) {
  const ready = overnight.state === 'ready'
  const disabled = ready && !overnight.permitted
  const target = ready ? overnight.targetSoc + '%' : messages[overnight.state][0]
  const rows = [['Overnight target', target]]

  if (ready) {
    rows.push(
      ['Charging window', chargingHours(overnight)],
      ['AC charging for period', disabled ? 'Disabled' : 'Permitted'],
      ['Last updated', clock.format(overnight.observedAt)],
    )
  }

  const layout = sidebar
    ? 'flex-col text-badge narrow:min-[381px]:flex-row narrow:min-[381px]:gap-10'
    : 'gap-10 text-scale narrow:gap-10'
  // Shorten the label before a long ETA can displace the power charts.
  const width = sidebar
    ? 'ml-auto h-54'
    : 'h-48 w-360 min-w-0 @container narrow:w-auto narrow:[container-type:normal]'

  return (
    <BatteryDetails
      centered
      sidebar={sidebar}
      label={`Overnight target ${target}${disabled ? ', AC charging disabled' : ''}`}
      rows={rows}
      note={ready ? undefined : messages[overnight.state][1]}
      className={`${width} text-muted narrow:ml-auto narrow:h-88`}
    >
      <Icon name="target" className="size-26 text-home narrow:size-34" />

      <span
        className={`flex items-center narrow:text-meta max-[380px]:flex-col max-[380px]:gap-0 ${layout}`}
      >
        <span>
          <span className="hidden @min-[20rem]:inline">Overnight target</span>
          <span className="@min-[20rem]:hidden">Target</span>
          {disabled && <span className="text-warning"> off</span>}
        </span>

        {ready ? (
          <strong className="font-number text-today tracking-tight text-ink narrow:text-energy">
            {target}
          </strong>
        ) : (
          <span className="font-bold text-warning">{target}</span>
        )}
      </span>
    </BatteryDetails>
  )
}
