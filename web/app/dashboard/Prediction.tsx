import { useEffect, useId, useRef, useState } from 'react'

import type { BatteryPrediction } from '../../model'
import type { RangeKey } from '../../ranges'

import { formatDuration } from './duration'
import { Icon } from './icons'

const messages = {
  full: 'Fully charged',
  reserve: 'At reserve',
  holding: 'Holding steady',
}

type Moving = Extract<BatteryPrediction, { hoursRemaining: number }>

interface Props {
  prediction: BatteryPrediction
  range: RangeKey
  clock: Intl.DateTimeFormat
}

function WindowMargin({ margin, time }: { margin: number; time: string }) {
  const enough = margin >= 0
  const duration = formatDuration(Math.abs(margin))
  const direction = enough ? 'past' : 'short of'
  const label = margin === 0 ? 'Reaches ' + time : `${duration} ${direction} ${time}`

  return (
    <span
      className={`flex h-32 items-center gap-8 text-caption font-semibold narrow:h-42
        ${enough ? 'text-reading-green' : 'text-outage'}`}
    >
      <Icon name={enough ? 'check' : 'warning'} className="size-26 narrow:size-32" />
      {label}
    </span>
  )
}

function Estimate({ prediction, range, clock }: Props & { prediction: Moving }) {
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
  const cutoff = prediction.gridCharge
  const time = cutoff && clock.format(cutoff.startsAt).replace(':00', '')
  const rowHeight = cutoff ? 'narrow:h-46' : 'narrow:h-88'
  const duration = formatDuration(prediction.hoursRemaining)
  const power = Math.abs(prediction.averagePowerKw).toFixed(1)
  const energy = prediction.remainingKwh.toFixed(1)

  return (
    <div
      ref={container}
      className="relative"
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setOpen(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setOpen(false)
      }}
    >
      <button
        type="button"
        aria-describedby={open ? id : undefined}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) setOpen(true)
        }}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        className="flex flex-col items-start cursor-help rounded-sm
          focus-visible:outline-2 focus-visible:outline-home"
      >
        <span className={`flex h-42 items-center gap-12 ${rowHeight}`}>
          <span
            className={`flex items-center gap-8 font-semibold
              ${charging ? 'text-battery' : 'text-warning'}`}
          >
            <Icon name={charging ? 'up' : 'down'} className="size-26 narrow:size-32" />
            {duration} until {target}
          </span>

          <span className="text-scale text-muted narrow:text-caption">· {range} average</span>
        </span>

        {cutoff && time && <WindowMargin margin={cutoff.marginHours} time={time} />}
      </button>

      {open && (
        <dl
          id={id}
          role="tooltip"
          className="pointer-events-none absolute left-0 top-full z-10 grid w-full gap-16
            rounded-xl border border-line bg-[#141e2b] p-22 text-scale text-label
            shadow-xl narrow:text-meta"
        >
          <div className="flex justify-between">
            <dt>{charging ? 'Average charging power' : 'Average discharge power'}</dt>
            <dd className="font-bold text-ink">{power} kW</dd>
          </div>

          <div className="flex justify-between">
            <dt>{charging ? `Energy until ${target}` : 'Available above reserve'}</dt>
            <dd className="font-bold text-ink">{energy} kWh</dd>
          </div>

          <div className="flex justify-between">
            <dt>Estimated time remaining</dt>
            <dd className="font-bold text-ink">{duration}</dd>
          </div>

          {time && (
            <div className="flex justify-between">
              <dt>Grid charging starts</dt>
              <dd className="font-bold text-ink">{time}</dd>
            </div>
          )}
        </dl>
      )}
    </div>
  )
}

export function Prediction({ prediction, range, clock }: Props) {
  return (
    <div className="mt-6 min-h-42 text-tick narrow:mt-0 narrow:min-h-88 narrow:text-meta">
      {'hoursRemaining' in prediction ? (
        <Estimate prediction={prediction} range={range} clock={clock} />
      ) : (
        prediction.state !== 'unavailable' && (
          <div className="flex h-42 items-center gap-12 text-muted narrow:h-88">
            <span>{messages[prediction.state]}</span>
            <span className="text-scale narrow:text-caption">· {range} average</span>
          </div>
        )
      )}
    </div>
  )
}
