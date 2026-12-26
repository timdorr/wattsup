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
  const schedule = prediction.gridCharge
  const cutoff = schedule && schedule.startsAt > now ? schedule : null
  const time = cutoff && clock.format(cutoff.startsAt).replace(':00', '')
  const enough = cutoff && cutoff.marginHours >= 0

  const duration = formatCountdown(prediction.hoursRemaining)
  const cutoffLabel = time?.toLowerCase().replace(/\s+([ap])m$/, '$1')
  const countdown = cutoff && formatCountdown((cutoff.startsAt - now) / 3_600_000)
  const description = time
    ? `${duration} to ${target}. ${countdown} at ${time}. ${enough ? 'Enough charge' : 'Shortfall'}.`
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
          focus-visible:outline-2 focus-visible:outline-home narrow:h-88"
      >
        <span
          className={`flex items-center gap-8 ${charging ? 'text-battery' : 'text-warning'}`}
        >
          <Icon name={charging ? 'up' : 'down'} className="size-24 narrow:size-32" />
          {duration} to {target}
        </span>

        {cutoff && time && (
          <>
            <span className="text-muted"> · </span>

            <span
              className={`flex items-center gap-8 ${enough ? 'text-reading-green' : 'text-outage'}`}
            >
              <Icon name={enough ? 'check' : 'warning'} className="size-24 narrow:size-32" />
              {countdown} at {cutoffLabel}
            </span>
          </>
        )}
      </button>

      {open && (
        <dl
          id={id}
          role="tooltip"
          className={`pointer-events-none absolute z-10 grid gap-16
            rounded-xl border border-line bg-[#141e2b] p-22 text-scale text-label shadow-xl
            narrow:top-full narrow:bottom-auto narrow:left-0 narrow:w-full narrow:text-meta
            ${sidebar ? 'left-0 top-full w-full' : 'right-0 bottom-full w-474'}`}
        >
          <div className="flex justify-between">
            <dt>
              {charging ? 'Average charge' : 'Average discharge'} ({range})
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

          {cutoff && time && (
            <>
              <div className="flex justify-between">
                <dt>Grid charging starts</dt>
                <dd className="font-bold text-ink">{time}</dd>
              </div>

              <div className="flex justify-between">
                <dt>{enough ? 'Time to spare' : 'Shortfall'}</dt>
                <dd className="font-bold text-ink">
                  {formatDuration(Math.abs(cutoff.marginHours))}
                </dd>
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
    <div className={`h-42 text-caption narrow:h-88 ${sidebar ? 'w-full' : ''}`}>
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
