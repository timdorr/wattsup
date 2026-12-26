export function formatDuration(hours: number) {
  if (!Number.isFinite(hours) || hours < 0) return ''
  if (hours < 1 / 60) return '<1m'

  const minutes = Math.round(hours * 60)
  if (minutes < 60) return minutes + 'm'

  if (minutes < 24 * 60) {
    const rest = String(minutes % 60).padStart(2, '0')
    return `${Math.floor(minutes / 60)}h ${rest}m`
  }

  const wholeHours = Math.round(hours)
  return `${Math.floor(wholeHours / 24)}d ${wholeHours % 24}h`
}

export function formatCountdown(hours: number) {
  if (!Number.isFinite(hours) || hours < 0) return ''
  if (hours < 1 / 60) return '<1m'

  const minutes = Math.round(hours * 60)
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`
}
