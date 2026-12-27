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

  return (
    <BatteryDetails
      centered
      sidebar={sidebar}
      label={`Overnight target ${target}${disabled ? ', AC charging disabled' : ''}`}
      rows={rows}
      note={ready ? undefined : messages[overnight.state][1]}
      className={`h-48 text-scale narrow:ml-auto narrow:h-88 narrow:text-meta ${sidebar ? 'ml-auto' : ''}`}
    >
      <Icon name="target" className="size-26 text-home narrow:size-34" />

      {ready ? (
        <strong className="font-number text-tick tracking-tight text-ink narrow:text-today">
          {target}
        </strong>
      ) : (
        <span className="font-bold text-warning">{target}</span>
      )}

      {disabled && <span className="text-warning">Off</span>}
    </BatteryDetails>
  )
}
