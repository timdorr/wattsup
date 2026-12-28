import type { Live } from '../../server/dashboard'
import type { RangeKey } from '../ranges'

import { BatteryDetails } from './BatteryDetails'
import { clock, shortTime } from './clock'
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

type Estimate = Live['prediction']

function duration(hours: number, compact = false) {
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

function destination(prediction: Extract<Estimate, { hoursRemaining: number }>) {
  if (prediction.overnight) return 'target'
  return prediction.state === 'charging' ? 'full' : prediction.targetSoc + '%'
}

function windowEstimate(charge: NonNullable<Estimate['gridCharge']>) {
  const { startsAt, marginHours, projectedSoc } = charge
  const time = shortTime(startsAt)
  const level = Math.round(projectedSoc) + '%'
  const label = `${level} at ${time.toLowerCase().replace(/\s+([ap])m$/, '$1')}`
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

interface Props extends Pick<Live, 'prediction' | 'schedule'> {
  soc?: number
  range: RangeKey
}

export function Prediction({ prediction, schedule, soc, range }: Props) {
  const { state, gridCharge } = prediction
  const comparison = gridCharge && windowEstimate(gridCharge)
  const style = 'flex h-42 items-center text-caption narrow:h-88 max-[380px]:text-scale'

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
    ? `${duration(prediction.hoursRemaining)} to ${target}`
    : messages[prediction.state]

  const power = session
    ? 'Average charging power'
    : `Average ${charging ? 'charge' : 'discharge'} (${range})`
  const energy = charging ? `Energy until ${target}` : 'Available above reserve'

  const plan = schedule.state === 'ready' && schedule
  const { expected, requiredChargeKwh } = gridCharge ?? {}
  const charge = comparison && plan && expected && requiredChargeKwh !== undefined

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
      label={comparison ? `${label}. ${comparison.description}` : label}
      rows={[
        moving && [power, Math.abs(prediction.averagePowerKw).toFixed(1) + ' kW'],
        session && soc !== undefined && ['Current SOC', Math.round(soc) + '%'],
        session && ['Overnight target', prediction.targetSoc + '%'],
        moving && [energy, prediction.remainingKwh.toFixed(1) + ' kWh'],
        moving && ['Estimated time remaining', duration(prediction.hoursRemaining)],
        session && ['Estimated completion', clock.format(session.completionAt)],

        comparison && [`Projected SOC at ${comparison.time}`, comparison.level],
        comparison?.margin,
        charge && ['Overnight target', plan.targetSoc + '%'],
        charge && ['Grid charge expected', answers[expected]],
        charge && ['Expected battery charge', requiredChargeKwh.toFixed(1) + ' kWh'],
        (session || comparison) && plan && ['Charging window', chargingHours(plan)],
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
