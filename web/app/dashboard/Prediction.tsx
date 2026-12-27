import { useEffect, useId, useRef, useState } from 'react'

import type { BatteryPrediction } from '../model'
import type { RangeKey } from '../ranges'

import { Icon } from './icons'

const messages = {
  full: 'Fully charged',
  reserve: 'At reserve',
  holding: 'Holding steady',
}

type Moving = Extract<BatteryPrediction, { hoursRemaining: number }>

interface Props {
  sidebar: boolean
  now: number
  prediction: BatteryPrediction
  range: RangeKey
  clock: Intl.DateTimeFormat
}

function duration(hours: number, compact = false) {
  if (!Number.isFinite(hours) || hours < 0) return ''
  if (hours < 1 / 60) return '<1m'

  const minutes = Math.round(hours * 60)
  const whole = Math.floor(minutes / 60)
  const rest = String(minutes % 60).padStart(2, '0')
  if (compact) return `${whole}:${rest}`
  if (minutes < 60) return minutes + 'm'
  if (whole < 24) return `${whole}h ${rest}m`

  const rounded = Math.round(hours)
  return `${Math.floor(rounded / 24)}d ${rounded % 24}h`
}

function windowEstimate(
  schedule: Moving['gridCharge'],
  now: number,
  clock: Intl.DateTimeFormat,
) {
  if (!schedule || schedule.startsAt <= now) return null

  // Both projections use the same SOC measurement and unrounded discharge rate.
  const { startsAt, marginHours, projectedSoc } = schedule
  const enough = marginHours >= 0
  const hours = Math.abs(marginHours)
  const time = clock.format(startsAt).replace(':00', '')
  const shortTime = time.toLowerCase().replace(/\s+([ap])m$/, '$1')
  const level = Math.round(projectedSoc) + '%'
  const remaining = hours === 0 ? '0:00' : duration(hours, true)
  const detail = hours === 0 ? '0m' : duration(hours)

  return {
    enough,
    time,
    level,
    label: `${level} at ${shortTime} (${remaining} ${enough ? 'left' : 'short'})`,
    description: `${level} at ${time}. ${detail} ${enough ? 'left above reserve' : 'short of grid charging'}`,
    detail,
  }
}

function Estimate({ prediction, range, clock, now, sidebar }: Props & { prediction: Moving }) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return

    function dismiss(event: PointerEvent) {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }

    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }

    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)

    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const charging = prediction.state === 'charging'
  const target = charging && prediction.targetSoc === 100 ? 'full' : prediction.targetSoc + '%'
  const remaining = duration(prediction.hoursRemaining)
  const comparison = windowEstimate(prediction.gridCharge, now, clock)
  const description = comparison
    ? `${remaining} to ${target}. ${comparison.description}.`
    : undefined

  const details = [
    [
      `Weighted ${charging ? 'charge' : 'discharge'} (${range})`,
      Math.abs(prediction.averagePowerKw).toFixed(1) + ' kW',
    ],
    [
      charging ? `Energy until ${target}` : 'Available above reserve',
      prediction.remainingKwh.toFixed(1) + ' kWh',
    ],
    ['Estimated time remaining', remaining],
  ]
  if (comparison) {
    details.push(
      ['Grid charging starts', comparison.time],
      ['Projected battery level', comparison.level],
      [
        `${comparison.enough ? 'Runtime' : 'Shortfall'} at ${comparison.time}`,
        comparison.detail,
      ],
    )
  }

  return (
    <div
      ref={container}
      className={`relative narrow:static ${sidebar ? 'w-full' : ''}`}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setOpen(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setOpen(false)
      }}
    >
      <button
        type="button"
        aria-label={description}
        aria-describedby={open ? id : undefined}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) setOpen(true)
        }}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        className="flex h-42 items-center gap-12 cursor-help rounded-sm font-semibold
          focus-visible:outline-2 focus-visible:outline-home narrow:h-88 max-[350px]:gap-6"
      >
        <span
          className={`flex items-center gap-8 ${charging ? 'text-battery' : 'text-warning'}`}
        >
          <Icon name={charging ? 'up' : 'down'} className="size-24 narrow:size-32" />
          {duration(prediction.hoursRemaining, true)} to {target}
        </span>

        {comparison && (
          <>
            <span className="text-muted"> · </span>

            <span
              className={`flex items-center gap-8 ${comparison.enough ? 'text-reading-green' : 'text-outage'}`}
            >
              <Icon
                name={comparison.enough ? 'check' : 'warning'}
                className="size-24 narrow:size-32"
              />
              {comparison.label}
            </span>
          </>
        )}
      </button>

      {open && (
        <dl
          id={id}
          role="tooltip"
          className={`pointer-events-none absolute z-10 grid gap-16
            rounded-xl border border-line bg-surface p-22 text-scale text-label shadow-xl
            narrow:top-full narrow:bottom-auto narrow:left-0 narrow:w-full narrow:text-meta
            ${sidebar ? 'left-0 top-full w-full' : 'right-0 bottom-full w-474'}`}
        >
          {details.map(([label, value]) => (
            <div key={label} className="flex justify-between">
              <dt>{label}</dt>
              <dd className="font-bold text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}

export function Prediction(props: Props) {
  const { prediction, sidebar } = props

  return (
    <div
      className={`h-42 text-caption narrow:h-88 max-[350px]:text-scale
        max-[380px]:relative max-[380px]:order-last max-[380px]:w-full ${sidebar ? 'w-full' : ''}`}
    >
      {'hoursRemaining' in prediction ? (
        <Estimate {...props} prediction={prediction} />
      ) : (
        prediction.state !== 'unavailable' && (
          <div className="flex h-full items-center text-muted">
            {messages[prediction.state]}
          </div>
        )
      )}
    </div>
  )
}
