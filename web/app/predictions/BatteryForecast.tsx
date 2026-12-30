import { area, curveMonotoneX, line } from 'd3-shape'
import { useId } from 'react'

import { Icon } from '../dashboard/icons'

import type { Model, Night, Projection } from './types'

const ticks = ['11p', '3a', '7a', '11a', '3p', '7p', '11p']
const fields = [
  ['solar', 'Solar', 'text-solar'],
  ['home', 'Home', 'text-home'],
  ['minimum', 'Minimum', 'text-battery'],
] as const

function Curve({ curve, morning }: Pick<Projection, 'curve'> & Pick<Night, 'morning'>) {
  const gradient = useId()
  const end = curve.length - 1
  const x = (i: number) => (i * 100) / end
  const y = (soc: number) => ((100 - soc) * 100) / 80
  const across = (_: number, i: number) => x(i)
  const path = line(across, y).curve(curveMonotoneX)
  const fill = area(across, 100, y).curve(curveMonotoneX)
  const rising = curve[morning + 3] > curve[morning] + 1 && curve[morning] > 36

  return (
    <div
      role="img"
      aria-label={`Projected battery from ${Math.round(curve[0])}% at 11 PM to ${Math.round(curve[morning])}% at 7 AM and ${Math.round(curve[end])}% at 11 PM Eastern`}
      className="relative mr-24 mt-32 ml-46 h-150 text-[0.875em] narrow:mt-22 narrow:mr-12 narrow:ml-32 narrow:h-123 narrow:text-[0.7em]"
    >
      <div
        className="absolute inset-y-0 left-0 border-r border-dashed border-baseline bg-[#121b21]"
        style={{ width: `${x(morning)}%` }}
      />
      {[100, 80, 60, 40, 20].map((v) => (
        <div
          key={v}
          style={{ top: `${y(v)}%` }}
          className={`absolute w-full border-t ${v === 20 ? 'border-dashed border-baseline/75' : 'border-guide'}`}
        >
          <span className="absolute right-full mr-10 -translate-y-1/2 text-[#92a2b6] narrow:mr-6">
            {v}%
          </span>
        </div>
      ))}

      <svg
        className="absolute size-full overflow-visible"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <linearGradient id={gradient} x2="0" y2="1">
          <stop stopColor="var(--color-battery)" stopOpacity=".27" />
          <stop offset="1" stopColor="var(--color-battery)" stopOpacity=".015" />
        </linearGradient>
        <path d={fill(curve) ?? undefined} fill={`url(#${gradient})`} />
        <path
          d={path(curve) ?? undefined}
          fill="none"
          stroke="var(--color-battery)"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          className="stroke-[0.24rem] narrow:stroke-[2.5px]"
        />
      </svg>

      {[0, morning, end].map((i) => (
        <div
          key={i}
          style={{ left: `${x(i)}%`, top: `${y(curve[i])}%` }}
          className="absolute size-12 -translate-1/2 rounded-full border-2 border-canvas bg-battery narrow:size-10"
        >
          {i !== 0 && (
            <span
              className={`absolute font-number text-[1.2em] font-bold text-battery [text-shadow:0_1px_3px_black,0_0_5px_black] ${i === end ? 'right-0 bottom-full mb-14' : rising ? 'left-full top-full ml-4' : 'left-full bottom-full ml-4'}`}
            >
              {Math.round(curve[i])}%
            </span>
          )}
        </div>
      ))}

      {/* The extra or missing DST hour falls between 11 PM and 3 AM. */}
      {ticks.map((label, i) => (
        <span
          key={i}
          style={{ left: `${x(i === 0 ? 0 : morning + 16 * (i - 2))}%` }}
          className={`absolute top-full mt-12 narrow:mt-10 ${i === 0 ? '' : i === 6 ? '-translate-x-full' : '-translate-x-1/2'} ${i === 2 ? 'font-bold' : 'text-muted'}`}
        >
          {label}
          <span className="narrow:hidden">m</span>
        </span>
      ))}
    </div>
  )
}

interface Props {
  plan?: Projection
  model: Model
  night: Night
  missing: string
  asOf: string | null
}

export function BatteryForecast({ plan, model, night, missing, asOf }: Props) {
  return (
    <section
      aria-label="Battery forecast"
      className="min-w-0 narrow:border-t narrow:border-line narrow:pt-20"
    >
      <div className="flex items-baseline justify-between">
        <h2 className="font-heading text-[1.375em] font-bold whitespace-nowrap tracking-tight narrow:text-[1.125em]">
          Battery forecast
        </h2>
        <span className="text-right text-muted narrow:text-[.75em]">
          <span className="narrow:hidden">
            {plan ? `Next ${(plan.curve.length - 1) / 4} hours` : 'Unavailable'}{' '}
          </span>
          <span className="hidden narrow:inline">{asOf ?? 'Unavailable'} </span>· {model}
        </span>
      </div>
      {plan ? (
        <Curve curve={plan.curve} morning={night.morning} />
      ) : (
        <div
          className="my-28 grid h-192 place-items-center border-y border-guide text-center text-muted narrow:my-20 narrow:h-134 narrow:text-[.875em]"
          role="status"
        >
          {missing}
        </div>
      )}
      <dl className="mt-46 grid grid-cols-3 gap-10 narrow:mt-38">
        {fields.map(([key, label, color]) => {
          const value = plan?.[key]
          return (
            <div
              key={key}
              className="flex items-center gap-10 narrow:flex-col narrow:items-start narrow:gap-6"
            >
              <dt className="flex items-center gap-8 text-[1.06em] text-muted narrow:gap-6 narrow:text-[.82em]">
                <Icon
                  name={key === 'minimum' ? 'battery' : key}
                  className={`size-22 narrow:size-16 ${color}`}
                />
                {label}
              </dt>
              <dd
                className={`whitespace-nowrap font-number text-[1.375em] font-bold tracking-tight ${color}`}
              >
                {value == null
                  ? '—'
                  : `${Math.round(value)}${key === 'minimum' ? '%' : ' kWh'}`}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
