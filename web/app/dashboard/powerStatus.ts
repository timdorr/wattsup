import { powerChannels, type PowerChannel, type RecentPower } from '../../model'

const warningMs = 15_000

// The dashboard keeps the last value even when the aligned live frame has
// gone stale. A new SOC or another channel cannot reset a missing meter's age.
export function powerStatus(power: RecentPower, now: number, watchingSince: number) {
  const delayed: PowerChannel[] = []
  let latest: number | null = null

  for (const key of powerChannels) {
    const sample = power[key]
    const at = sample && sample.at <= now ? sample.at : null
    if (at !== null && (latest === null || at > latest)) latest = at

    // Give a channel without its first sample the same startup grace period.
    if (now - (at ?? watchingSince) >= warningMs) delayed.push(key)
  }

  const unavailable = now - (latest ?? watchingSince) >= warningMs
  return { latest, delayed, unavailable }
}

export type PowerStatus = ReturnType<typeof powerStatus>
