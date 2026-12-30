import { useEffect, useRef, useState, type SubmitEvent } from 'react'

import { useAction } from '@reduxjs/waypoint'

import type { SetTarget } from '../../routes/dashboard'
import type { Schedule } from '../../server/db'

import { BatteryDetails } from './BatteryDetails'
import { clock, shortTime } from './clock'
import { Icon } from './icons'

const messages = {
  unavailable: ['N/A', 'No valid overnight schedule is available.'],
  stale: ['Stale', 'The overnight schedule has not been read recently.'],
}

const numberStyle = 'font-number text-tick font-bold tracking-tight text-ink narrow:text-today'

export function chargingHours({ startsAt, endsAt }: { startsAt: number; endsAt: number }) {
  return shortTime(startsAt) + ' – ' + shortTime(endsAt)
}

function selectTarget(input: HTMLInputElement | null) {
  input?.focus()
  input?.select()
}

function TargetEditor({ target, action }: { target: number | null; action: SetTarget }) {
  const { submit, pending } = useAction(action)
  const [expected, setExpected] = useState<number | null>(null)
  const [message, setMessage] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 5000)
    return () => clearTimeout(timer)
  }, [message])

  // The input keeps its draft across polls, but only for the target the user saw.
  if (expected !== null && target !== expected) {
    setExpected(null)
    setMessage(
      target === null
        ? 'Schedule unavailable. Edit canceled.'
        : 'Target changed. Edit canceled.',
    )
  }

  useEffect(() => {
    if (expected === null) return

    function outside(event: PointerEvent) {
      if (!form.current?.contains(event.target as Node)) setExpected(null)
    }

    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [expected])

  function close() {
    setExpected(null)
    requestAnimationFrame(() => button.current?.focus())
  }

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || expected === null || target !== expected) return

    const value = Number(new FormData(event.currentTarget).get('target'))
    if (value === expected) return close()

    setExpected(null)
    const result = await submit(
      { target: value, expected },
      { signal: AbortSignal.timeout(15_000) },
    )
    if (result?.status === 'success') {
      setMessage(result.data ?? 'Target applied.')
    } else if (result?.status === 'invalid') {
      setMessage(result.issues[0]?.message ?? 'Could not update the target.')
    } else {
      setMessage(
        result?.status === 'failed' && result.code === 403
          ? 'Editing is no longer authorized.'
          : 'No confirmation. Check the latest reading.',
      )
    }
  }

  if (expected !== null && expected === target) {
    return (
      <form
        ref={form}
        onSubmit={save}
        onKeyDown={(event) => {
          if (event.key === 'Escape') close()
        }}
        className={`flex items-center gap-5 max-[350px]:-mr-20 ${numberStyle}`}
      >
        <input
          ref={selectTarget}
          name="target"
          aria-label="Overnight target percentage"
          type="number"
          inputMode="numeric"
          enterKeyHint="done"
          min={20}
          max={100}
          required
          defaultValue={expected}
          className="h-44 w-[3.6ch] rounded-sm bg-surface text-center outline-2 outline-home
            [appearance:textfield] narrow:h-68 [&::-webkit-inner-spin-button]:appearance-none"
        />
        <span>%</span>

        <button
          type="submit"
          aria-label="Save overnight target"
          className="ml-6 flex size-48 min-h-[40px] min-w-[40px] cursor-pointer items-center
            justify-center rounded-md bg-home/20 text-home hover:bg-home/30
            focus-visible:outline-2 focus-visible:outline-home max-[350px]:ml-0"
        >
          <Icon name="check" className="size-28 narrow:size-40" />
        </button>
      </form>
    )
  }

  return (
    <>
      {target !== null && (
        <button
          ref={button}
          type="button"
          aria-label={`Edit overnight target, ${target}%`}
          disabled={pending}
          onClick={() => {
            setMessage('')
            setExpected(target)
          }}
          className={`h-full cursor-pointer rounded-sm hover:text-home focus-visible:outline-2
            focus-visible:outline-home disabled:cursor-wait ${numberStyle}`}
        >
          {target}%
        </button>
      )}

      {(pending || message) && (
        <span
          role="status"
          className="absolute top-full right-0 z-20 mt-4 rounded-md border border-line bg-surface
            px-16 py-12 text-caption leading-snug whitespace-normal text-ink shadow-xl"
        >
          {pending ? 'Saving…' : message}
        </span>
      )}
    </>
  )
}

export function OvernightTarget({
  schedule,
  setTarget,
}: {
  schedule: Schedule
  setTarget?: SetTarget | undefined
}) {
  const ready = schedule.state === 'ready'
  const disabled = ready && !schedule.permitted
  const target = ready ? schedule.targetSoc + '%' : messages[schedule.state][0]
  const editable = setTarget && ready && schedule.targetSoc >= 20

  return (
    <div className="flex h-48 items-center gap-10 text-scale narrow:ml-auto narrow:h-88 narrow:text-meta">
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
        className="h-full"
      >
        <Icon name="target" className="size-26 text-home narrow:size-34" />

        {!editable &&
          (ready ? (
            <strong className={numberStyle}>{target}</strong>
          ) : (
            <span className="font-bold text-warning">{target}</span>
          ))}

        {!editable && disabled && <span className="text-warning">Off</span>}
      </BatteryDetails>

      {setTarget && (
        <TargetEditor target={editable ? schedule.targetSoc : null} action={setTarget} />
      )}
      {editable && disabled && <span className="text-warning">Off</span>}
    </div>
  )
}
