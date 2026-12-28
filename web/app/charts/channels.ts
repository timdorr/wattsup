import type { Channel, Power } from '../../server/db'
import { timeZone } from '../time'

export const channels: Record<Channel, { name: string; color: string }> = {
  solar: { name: 'Solar', color: 'text-solar' },
  home: { name: 'Home', color: 'text-home' },
  battery: { name: 'Battery', color: 'text-battery' },
  grid: { name: 'Grid', color: 'text-grid' },
  soc: { name: 'Battery level', color: 'text-battery' },
}

export const clock = new Intl.DateTimeFormat('en-US', {
  timeZone,
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  timeZoneName: 'short',
})

export function slotLabel(ms: number) {
  return ms < 60_000 ? `${ms / 1000} sec average` : `${ms / 60_000} min average`
}

export function direction(channel: keyof Power, watts: number) {
  if (!watts) return 'Idle'
  if (channel === 'solar') return 'Generating'
  if (channel === 'home') return 'Consuming'
  if (channel === 'battery') return watts > 0 ? 'Discharging' : 'Charging'
  return watts > 0 ? 'Importing' : 'Exporting'
}

export function readingText(channel: Channel, value: number) {
  if (channel === 'soc') return `${Math.round(value)}%`

  const power = `${(Math.abs(value) / 1000).toFixed(2)} kW`
  if (channel === 'solar' || channel === 'home') return power
  return `${power} ${direction(channel, value).toLowerCase()}`
}
