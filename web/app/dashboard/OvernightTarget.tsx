import type { Schedule } from '../../server/db'

import { BatteryDetails } from './BatteryDetails'
import { clock, shortTime } from './clock'
import { Icon } from './icons'

const messages = {
  unavailable: ['N/A', 'No valid overnight schedule is available.'],
  stale: ['Stale', 'The overnight schedule has not been read recently.'],
}

export function chargingHours({ startsAt, endsAt }: { startsAt: number; endsAt: number }) {
  return shortTime(startsAt) + ' – ' + shortTime(endsAt)
}

export function OvernightTarget({ schedule }: { schedule: Schedule }) {
  const ready = schedule.state === 'ready'
  const disabled = ready && !schedule.permitted
  const target = ready ? schedule.targetSoc + '%' : messages[schedule.state][0]

  return (
    <BatteryDetails
      centered
      label={`Overnight target ${target}${disabled ? ', AC charging disabled' : ''}`}
      rows={[
        ['Overnight target', target],
        ready && ['Charging window', chargingHours(schedule)],
        ready && ['AC charging for period', disabled ? 'Disabled' : 'Permitted'],
        ready && ['Last updated', clock.format(schedule.observedAt)],
      ]}
      note={ready ? undefined : messages[schedule.state][1]}
      className="h-48 text-scale narrow:ml-auto narrow:h-88 narrow:text-meta"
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
