import { useState } from 'react'

import { clock } from '../dashboard/clock'
import { timeZone } from '../time'

import { BatteryForecast } from './BatteryForecast'
import { History } from './History'
import { models, type Model, type PredictionPage, type Projection } from './types'

import '../dashboard/theme.css'

const namedDate = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' })

const localDate = new Intl.DateTimeFormat('en-CA', {
  timeZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function Header({ active }: { active: boolean }) {
  return (
    <header className="flex h-79 items-center justify-between border-b border-line narrow:h-55">
      <h1 className="flex items-center gap-18 font-heading text-[1.5em] font-bold tracking-tight narrow:gap-10 narrow:text-[1.065em]">
        <span className="flex items-center gap-7 text-[1.1em] narrow:gap-5">
          <svg
            aria-hidden="true"
            className="h-29 w-26 fill-solar narrow:h-21 narrow:w-19"
            viewBox="0 0 50 57"
          >
            <path d="M24 0h24L33 19h17L11 57l9-26H0Z" />
          </svg>
          WattsUp
        </span>
        <span className="font-sans font-normal text-[#647184]">/</span>
        Predictions
      </h1>
      <p className="flex items-center gap-10 text-muted narrow:gap-6 narrow:text-[.72em]">
        <span
          className={`size-8 rounded-full narrow:size-6 ${active ? 'bg-battery' : 'bg-warning'}`}
        />
        Shadow mode
        <span className="ml-24 border-l border-line py-4 pl-40 narrow:hidden">Read only</span>
      </p>
    </header>
  )
}

function NavButton({
  next = false,
  disabled,
  onClick,
}: {
  next?: boolean
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={next ? 'Next night' : 'Previous night'}
      disabled={disabled}
      onClick={onClick}
      className="grid size-40 cursor-pointer place-items-center rounded-lg enabled:hover:bg-surface disabled:cursor-default disabled:text-line"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={`size-24 narrow:size-20 ${next ? 'rotate-180' : ''}`}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m14 6-6 6 6 6" />
      </svg>
    </button>
  )
}

function unavailable(state: PredictionPage['state'], model: Model, index: number) {
  if (state === 'configuration') return 'Site or calibration data needed'
  if (state === 'pending') return 'Waiting for the first forecast'
  if (state === 'unavailable') return 'Prediction data unavailable'
  if (index) return `${model} does not cover this full night and day.`
  return `No complete ${model} forecast available.`
}

function forecastTime(plan: Projection) {
  const labels = { warming: 'Warming up', official: 'Official', preview: 'Preview' }
  return `${labels[plan.status]} · ${clock.format(plan.asOf)} ET`
}

export function Predictions({ data }: { data: PredictionPage }) {
  const [model, setModel] = useState<Model>('IFS')
  const [index, select] = useState(0)
  const night = data.nights[index]
  const plan = night?.plans[model]
  const date = Date.parse(night?.date ?? '')
  const offset = index + Number(data.nights[0]?.date !== localDate.format(data.now))
  const label =
    offset === 0 ? 'Tonight' : offset === 1 ? 'Tomorrow' : night && weekday.format(date)
  const missing = unavailable(data.state, model, index)

  return (
    <main
      className="mx-auto w-full bg-canvas px-50 font-sans text-[length:calc(var(--spacing)*16)] leading-tight text-ink tabular-nums
      [--spacing:clamp(0.75px,min(100vw/1440,100dvh/842),3px)]
      narrow:max-w-[550px] narrow:px-18 narrow:[--spacing:clamp(0.84px,0.25vw,1.375px)]
      [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-home"
    >
      <Header active={data.state === 'active'} />
      {night ? (
        <div className="grid grid-cols-[33%_1fr] gap-x-42 pt-30 pb-23 narrow:grid-cols-1 narrow:gap-y-20 narrow:py-17">
          <section
            aria-label="Overnight target"
            className="relative min-w-0 pr-43 narrow:pr-0
             after:absolute after:inset-y-0 after:right-0 after:bottom-18 after:w-px after:bg-line narrow:after:hidden"
          >
            <div className="-mt-6 -mr-8 flex h-40 items-center">
              <h2 className="mr-auto flex items-center gap-8 font-heading text-[1.44em] font-bold tracking-tight narrow:gap-6 narrow:text-[1.125em]">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                  className="size-22 text-battery narrow:size-18"
                >
                  <path d="M20 14A9 9 0 0 1 10 3a9.3 9.3 0 1 0 10 11z" />
                </svg>
                {label}
              </h2>
              <NavButton disabled={index === 0} onClick={() => select(index - 1)} />
              <time
                dateTime={night.date}
                className="min-w-124 text-center text-muted narrow:min-w-102 narrow:text-[.82em]"
              >
                {namedDate.format(date)}
              </time>
              <NavButton
                next
                disabled={index === data.nights.length - 1}
                onClick={() => select(index + 1)}
              />
            </div>
            <div
              aria-live="polite"
              className="grid h-128 grid-cols-[63%_1fr] items-center [container-type:inline-size] narrow:h-79 narrow:grid-cols-[53%_1fr]"
            >
              <strong
                className={`font-number leading-none -translate-y-3 tracking-[-.04em] text-battery ${plan?.target === 100 ? 'text-[min(6em,23cqw)] narrow:text-[19cqw]' : 'text-[min(7.125em,28.5cqw)] narrow:text-[23.6cqw]'}`}
              >
                {plan ? `${plan.target}%` : '—'}
              </strong>
              <div className="grid gap-6 pt-12 text-[min(1em,4.1cqw)] narrow:gap-3 narrow:pt-6 narrow:text-[.83em]">
                <strong className="whitespace-nowrap font-heading text-[1.1em] tracking-tight">
                  {index ? 'Tentative' : 'Suggested'} target
                </strong>
                <span className="text-[1.05em] text-muted">
                  {index
                    ? 'Planning only'
                    : data.configured == null
                      ? 'Setting unknown'
                      : `Set to ${data.configured}%`}
                </span>
                <span className="text-[#92a2b6]">11 PM – 7 AM</span>
              </div>
            </div>
            <div
              role="group"
              aria-label="Forecast model"
              className="mt-14 grid grid-cols-3 gap-8 narrow:mt-11"
            >
              {models.map((name) => {
                const value = night.plans[name]?.target
                return (
                  <button
                    type="button"
                    key={name}
                    aria-pressed={model === name}
                    onClick={() => setModel(name)}
                    className="flex h-53 cursor-pointer items-center justify-between gap-3 rounded-[.5em] border border-line bg-[#0b0f14] px-10 text-muted hover:border-muted
                      aria-pressed:border-[#179d7b] aria-pressed:bg-[#082b23] aria-pressed:text-battery narrow:h-42 narrow:px-9"
                  >
                    <strong className="text-[.875em] narrow:text-[.75em]">{name}</strong>
                    <strong
                      className={`font-number text-[1.25em] tracking-tight narrow:text-[1.06em] ${model === name ? '' : 'text-ink'}`}
                    >
                      {value == null ? '—' : `${value}%`}
                    </strong>
                  </button>
                )
              })}
            </div>
            <p className="mt-21 text-muted narrow:hidden">
              {plan ? forecastTime(plan) : 'Waiting for data'}
            </p>
          </section>
          <BatteryForecast
            {...{ night, plan, model, missing }}
            asOf={plan ? forecastTime(plan) : null}
          />
        </div>
      ) : (
        <p className="py-40 text-muted" role="status">
          {missing}
        </p>
      )}
      <History history={data.history} model={model} />
    </main>
  )
}
