import { readFileSync } from 'node:fs'

import * as v from 'valibot'

const id = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535))
const devices = v.pipe(v.array(id), v.nonEmpty())
const wattsPerUnit = v.pipe(
  v.number(),
  v.finite(),
  v.check((value) => value !== 0),
)

function distinct(ids: number[]) {
  return new Set(ids).size === ids.length
}

const meter = v.strictObject({
  register: id,
  wattsPerUnit,
  meters: v.pipe(
    v.array(devices),
    v.nonEmpty(),
    v.check((groups) => distinct(groups.flat()), 'Repeated meter device'),
  ),
})

const input = v.strictObject({
  device: id,
  registers: v.pipe(v.array(id), v.nonEmpty(), v.check(distinct, 'Repeated PV register')),
})

const bank = v.strictObject({
  devices,
  usableKwh: v.optional(v.pipe(v.number(), v.finite(), v.gtValue(0))),
})

const profile = v.strictObject({
  timeZone: v.string(),
  solar: v.strictObject({
    wattsPerUnit,
    inputs: v.pipe(
      v.array(input),
      v.nonEmpty(),
      v.check((inputs) => distinct(inputs.map((i) => i.device)), 'Repeated PV device'),
    ),
  }),
  home: meter,
  grid: meter,
  battery: meter,
  soc: v.strictObject({
    register: id,
    banks: v.pipe(
      v.array(bank),
      v.nonEmpty(),
      v.check((banks) => distinct(banks.flatMap((b) => b.devices)), 'Repeated SOC device'),
      v.check(
        (banks) => banks.length === 1 || banks.every((b) => b.usableKwh !== undefined),
        'Independent battery banks require usable capacities',
      ),
    ),
  }),
})

export type Site = v.InferOutput<typeof profile>

export function parseSite(value: unknown): Site {
  const site = v.parse(profile, value)

  // Reject unknown zones before starting the sampler.
  new Intl.DateTimeFormat('en', { timeZone: site.timeZone })

  return site
}

export function readSite(path: string): Site {
  return parseSite(JSON.parse(readFileSync(path, 'utf8')))
}
