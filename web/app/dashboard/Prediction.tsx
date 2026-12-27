import type { BatteryPrediction, GridCharge, Overnight } from '../model'
import type { RangeKey } from '../ranges'

import { BatteryDetails } from './BatteryDetails'
import { Icon } from './icons'
import { chargingHours } from './OvernightTarget'

const messages = {
  full: 'Fully charged',
  reserve: 'At reserve',
  holding: 'Holding steady',
  reached: 'Target reached',
  waiting: 'Waiting to charge',
  calculating: 'Calculating charge time',
  unavailable: '',
}

const answers = { yes: 'Yes', no: 'No', near: 'Near target' }

interface Props {
  sidebar: boolean
  now: number
  soc: number | null
  overnight?: Overnight
  prediction: BatteryPrediction
  range: RangeKey
  clock: Intl.DateTimeFormat
}

function duration(hours: number, compact = false) {
  if (hours === 0) return compact ? '0:00' : '0m'
  if (hours < 1 / 60) return '<1m'

  const minutes = Math.round(hours * 60)
  const whole = Math.floor(minutes / 60)
  const rest = String(minutes % 60).padStart(2, '0')
  if (compact && whole < 100) return `${whole}:${rest}`
  if (minutes < 60) return minutes + 'm'
  if (whole < 100) return `${whole}h ${rest}m`

  const rounded = Math.round(hours)
  return `${Math.floor(rounded / 24)}d ${rounded % 24}h`
}

function destination(prediction: Extract<BatteryPrediction, { hoursRemaining: number }>) {
  if (prediction.overnight) return 'target'
  if (prediction.state === 'charging' && prediction.targetSoc === 100) return 'full'
  return prediction.targetSoc + '%'
}

function windowEstimate(
  { startsAt, marginHours, projectedSoc }: GridCharge,
  clock: Intl.DateTimeFormat,
) {
  const time = clock.format(startsAt).replace(':00', '')
  const shortTime = time.toLowerCase().replace(/\s+([ap])m$/, '$1')
  const level = Math.round(projectedSoc) + '%'
  const label = `${level} at ${shortTime}`
  const description = `${level} at ${time}.`

  if (marginHours === null) return { time, level, label, description, color: 'text-label' }

  const enough = marginHours >= 0
  const hours = Math.abs(marginHours)
  const margin = duration(hours)
  return {
    time,
    level,
    label: `${label} (${duration(hours, true)} ${enough ? 'left' : 'short'})`,
    description: `${description} ${margin} ${enough ? 'left above reserve' : 'short of grid charging'}.`,
    color: enough ? 'text-reading-green' : 'text-outage',
    icon: enough ? 'check' : 'warning',
    margin: [`${enough ? 'Runtime' : 'Shortfall'} at ${time}`, margin],
  } as const
}

export function Prediction({ prediction, sidebar, overnight, now, clock, range, soc }: Props) {
  const { state, gridCharge } = prediction
  const comparison =
    gridCharge && gridCharge.startsAt > now ? windowEstimate(gridCharge, clock) : null
  const size = sidebar && comparison ? 'text-badge narrow:text-caption' : 'text-caption'
  const style = `flex h-42 items-center narrow:h-88 max-[380px]:text-scale ${size}`

  const moving = 'hoursRemaining' in prediction
  if (!moving && !comparison) {
    const reached = state === 'reached'
    return (
      <div className={`${style} gap-8 ${reached ? 'text-battery' : 'text-muted'}`}>
        {reached && <Icon name="check" className="size-24 narrow:size-32" />}
        {messages[prediction.state]}
      </div>
    )
  }

  const charging = state === 'charging'
  const session = moving && prediction.overnight
  const target = moving && destination(prediction)
  const label = moving
    ? `${duration(prediction.hoursRemaining, sidebar && !!gridCharge)} to ${target}`
    : messages[prediction.state]
  const description = comparison ? `${label}. ${comparison.description}` : label

  const power = session
    ? 'Average charging power'
    : `Average ${charging ? 'charge' : 'discharge'} (${range})`
  const energy = charging ? `Energy until ${target}` : 'Available above reserve'

  const schedule = overnight?.state === 'ready' ? overnight : null
  const { expected, requiredChargeKwh } = gridCharge ?? {}
  const charge = comparison && schedule && expected && requiredChargeKwh !== undefined

  let note: string | undefined
  if (session && session.late) {
    note = `At this rate, the battery will fall short when the window closes at ${clock.format(session.endsAt)}.`
  }
  if (charge) {
    note =
      'Assumes the current schedule and power trend continue. Grid imports may be higher due to household use and conversion losses.'
  }

  return (
    <BatteryDetails
      sidebar={sidebar}
      label={description}
      rows={[
        moving && [power, Math.abs(prediction.averagePowerKw).toFixed(1) + ' kW'],
        session && soc !== null && ['Current SOC', Math.round(soc) + '%'],
        session && soc !== null && ['Overnight target', prediction.targetSoc + '%'],
        moving && [energy, prediction.remainingKwh.toFixed(1) + ' kWh'],
        moving && ['Estimated time remaining', duration(prediction.hoursRemaining)],
        session && ['Estimated completion', clock.format(session.completionAt)],

        comparison && [`Projected SOC at ${comparison.time}`, comparison.level],
        comparison?.margin,
        charge && ['Overnight target', schedule.targetSoc + '%'],
        charge && ['Grid charge expected', answers[expected]],
        charge && ['Expected battery charge', requiredChargeKwh.toFixed(1) + ' kWh'],
        (session || comparison) && schedule && ['Charging window', chargingHours(schedule)],
      ]}
      note={note}
      className={style}
    >
      {moving ? (
        <span
          className={`flex items-center gap-8 font-semibold ${charging ? 'text-battery' : 'text-warning'}`}
        >
          <Icon name={charging ? 'up' : 'down'} className="size-24 narrow:size-32" />
          {label}
        </span>
      ) : (
        <span className="text-muted">{label}</span>
      )}

      {comparison && (
        <>
          <span className="text-muted">·</span>

          <span className={`flex items-center gap-8 font-semibold ${comparison.color}`}>
            {comparison.icon && (
              <Icon name={comparison.icon} className="size-24 narrow:size-32" />
            )}
            {comparison.label}
          </span>
        </>
      )}
    </BatteryDetails>
  )
}
