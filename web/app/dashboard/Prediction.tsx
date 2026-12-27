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

function windowEstimate(
  { startsAt, marginHours, projectedSoc }: GridCharge,
  clock: Intl.DateTimeFormat,
) {
  const time = clock.format(startsAt).replace(':00', '')
  const shortTime = time.toLowerCase().replace(/\s+([ap])m$/, '$1')
  const level = Math.round(projectedSoc) + '%'
  const enough = marginHours === null || marginHours >= 0
  const margin = marginHours === null ? null : duration(Math.abs(marginHours))
  let label = `${level} at ${shortTime}`
  let description = `${level} at ${time}.`

  if (marginHours !== null) {
    label += ` (${duration(Math.abs(marginHours), true)} ${enough ? 'left' : 'short'})`
    description += ` ${margin} ${enough ? 'left above reserve' : 'short of grid charging'}.`
  }

  return { time, level, margin, enough, description, label }
}

type Moving = Extract<BatteryPrediction, { hoursRemaining: number }>

interface Estimate {
  label: string
  rows: string[][]
  note?: string
}

function movingEstimate(prediction: Moving, { soc, range, clock, sidebar }: Props) {
  const rows: string[][] = []
  let note: string | undefined
  const charging = prediction.state === 'charging'
  const session = prediction.overnight
  const destination =
    charging && prediction.targetSoc === 100 ? 'full' : prediction.targetSoc + '%'
  const target = session ? 'target' : destination
  const remaining = duration(prediction.hoursRemaining)
  const compact = sidebar && prediction.gridCharge
  const label = `${compact ? duration(prediction.hoursRemaining, true) : remaining} to ${target}`

  rows.push([
    session
      ? 'Average charging power'
      : `Average ${charging ? 'charge' : 'discharge'} (${range})`,
    Math.abs(prediction.averagePowerKw).toFixed(1) + ' kW',
  ])

  if (session && soc !== null) {
    rows.push(
      ['Current SOC', Math.round(soc) + '%'],
      ['Overnight target', prediction.targetSoc + '%'],
    )
  }

  rows.push(
    [
      charging ? `Energy until ${target}` : 'Available above reserve',
      prediction.remainingKwh.toFixed(1) + ' kWh',
    ],
    ['Estimated time remaining', remaining],
  )

  if (session) {
    rows.push(['Estimated completion', clock.format(session.completionAt)])
    if (session.late) {
      note = `At this rate, the battery will fall short when the window closes at ${clock.format(session.endsAt)}.`
    }
  }

  return { label, rows, note }
}

function estimate(props: Props) {
  const { prediction, clock, now, overnight } = props
  const { gridCharge } = prediction
  const comparison =
    gridCharge && gridCharge.startsAt > now ? windowEstimate(gridCharge, clock) : null
  const details: Estimate =
    'hoursRemaining' in prediction
      ? movingEstimate(prediction, props)
      : { label: messages[prediction.state], rows: [] }
  const { rows } = details

  if (comparison && gridCharge) {
    const { time, level, margin, enough } = comparison
    rows.push([`Projected SOC at ${time}`, level])

    if (margin) rows.push([`${enough ? 'Runtime' : 'Shortfall'} at ${time}`, margin])

    const { expected, requiredChargeKwh } = gridCharge
    if (overnight?.state === 'ready' && expected && requiredChargeKwh !== undefined) {
      const answer = { yes: 'Yes', no: 'No', near: 'Near target' }
      rows.push(
        ['Overnight target', overnight.targetSoc + '%'],
        ['Grid charge expected', answer[expected]],
        ['Expected battery charge', requiredChargeKwh.toFixed(1) + ' kWh'],
      )
      details.note =
        'Assumes the current schedule and power trend continue. Grid imports may be higher due to household use and conversion losses.'
    }
  }

  if (
    overnight?.state === 'ready' &&
    (comparison || ('overnight' in prediction && prediction.overnight))
  ) {
    rows.push(['Charging window', chargingHours(overnight)])
  }

  return { ...details, comparison }
}

export function Prediction(props: Props) {
  const { prediction, sidebar } = props
  const { label, rows, comparison, note } = estimate(props)
  const { state } = prediction
  const size = sidebar && comparison ? 'text-badge narrow:text-caption' : 'text-caption'
  const style = `flex h-42 items-center narrow:h-88 max-[380px]:text-scale ${size}`

  if (!rows.length) {
    const reached = state === 'reached'
    return (
      <div className={`${style} gap-8 ${reached ? 'text-battery' : 'text-muted'}`}>
        {reached && <Icon name="check" className="size-24 narrow:size-32" />}
        {label}
      </div>
    )
  }

  const charging = state === 'charging'
  const comparisonStyle = !comparison?.margin
    ? 'text-label'
    : comparison.enough
      ? 'text-reading-green'
      : 'text-outage'
  const description = comparison ? `${label}. ${comparison.description}` : label

  return (
    <BatteryDetails
      sidebar={sidebar}
      label={description}
      rows={rows}
      note={note}
      className={style}
    >
      {'hoursRemaining' in prediction ? (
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

          <span className={`flex items-center gap-8 font-semibold ${comparisonStyle}`}>
            {comparison.margin && (
              <Icon
                name={comparison.enough ? 'check' : 'warning'}
                className="size-24 narrow:size-32"
              />
            )}
            {comparison.label}
          </span>
        </>
      )}
    </BatteryDetails>
  )
}
