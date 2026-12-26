import { useEffect, useId, useRef, useState } from 'react'

import type { BatteryPrediction } from '../../model'
import type { RangeKey } from '../../ranges'

import { formatCountdown, formatDuration } from './duration'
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
  const duration = hours === 0 ? '0:00' : formatCountdown(hours)
  const detail = hours === 0 ? '0m' : formatDuration(hours)

  return {
    enough,
    time,
    level,
    label: `${level} at ${shortTime} (${duration} ${enough ? 'left' : 'short'})`,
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
  const duration = formatCountdown(prediction.hoursRemaining)
  const comparison = windowEstimate(prediction.gridCharge, now, clock)
  const description = comparison
    ? `${formatDuration(prediction.hoursRemaining)} to ${target}. ${comparison.description}.`
    : undefined

  const power = Math.abs(prediction.averagePowerKw).toFixed(1)
  const energy = prediction.remainingKwh.toFixed(1)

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
          {duration} to {target}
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
          <div className="flex justify-between">
            <dt>
              {charging ? 'Weighted charge' : 'Weighted discharge'} ({range})
            </dt>
            <dd className="font-bold text-ink">{power} kW</dd>
          </div>

          <div className="flex justify-between">
            <dt>{charging ? `Energy until ${target}` : 'Available above reserve'}</dt>
            <dd className="font-bold text-ink">{energy} kWh</dd>
          </div>

          <div className="flex justify-between">
            <dt>Estimated time remaining</dt>
            <dd className="font-bold text-ink">{formatDuration(prediction.hoursRemaining)}</dd>
          </div>

          {comparison && (
            <>
              <div className="flex justify-between">
                <dt>Grid charging starts</dt>
                <dd className="font-bold text-ink">{comparison.time}</dd>
              </div>

              <div className="flex justify-between">
                <dt>Projected battery level</dt>
                <dd className="font-bold text-ink">{comparison.level}</dd>
              </div>

              <div className="flex justify-between">
                <dt>
                  {comparison.enough ? 'Runtime' : 'Shortfall'} at {comparison.time}
                </dt>
                <dd className="font-bold text-ink">{comparison.detail}</dd>
              </div>
            </>
          )}
        </dl>
      )}
    </div>
  )
}

export function Prediction({ prediction, range, clock, now, sidebar }: Props) {
  return (
    <div
      className={`h-42 text-caption narrow:h-88 max-[350px]:text-scale
        max-[380px]:relative max-[380px]:order-last max-[380px]:w-full ${sidebar ? 'w-full' : ''}`}
    >
      {'hoursRemaining' in prediction ? (
        <Estimate
          sidebar={sidebar}
          prediction={prediction}
          range={range}
          clock={clock}
          now={now}
        />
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
