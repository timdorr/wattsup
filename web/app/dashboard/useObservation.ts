import { useEffect, useState } from 'react'

import { isObservationRange, type RangeKey } from '../../ranges'

import type { Observation } from './selection'

// Undefined keeps the labeled bucket visible while moving or offline.
// A null response means the server found no sample close enough to use.
export function useObservation(range: RangeKey, target?: number) {
  const [cache, setCache] = useState(
    () => new Map<number, { value: Observation | null; expires: number }>(),
  )
  // A late collector flush can repair an incomplete frame. Recheck even a
  // missing result after a short interval while the pointer stays in place.
  const cached = target === undefined ? undefined : cache.get(target)

  useEffect(() => {
    if (target === undefined || !isObservationRange(range)) return

    if (cached) {
      if (cached.expires === Infinity) return

      const expiry = setTimeout(
        () => {
          setCache((previous) => {
            const recent = new Map(previous)
            recent.delete(target)
            return recent
          })
        },
        Math.max(0, cached.expires - Date.now()),
      )
      return () => clearTimeout(expiry)
    }

    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      const url = new URL(window.location.href)
      url.pathname = url.pathname.replace(/\/?$/, '/observation')
      url.search = new URLSearchParams({ range, at: String(target) }).toString()
      url.hash = ''

      try {
        const response = await fetch(url, { signal, cache: 'no-store' })
        if (!response.ok) return

        const value: Observation | null = await response.json()
        if (signal.aborted) return

        const partial = value === null || Object.values(value).includes(null)
        const expires = partial ? Date.now() + 10_000 : Infinity
        setCache((previous) => {
          const recent = new Map(previous)
          if (recent.size >= 32) recent.delete(recent.keys().next().value!)
          recent.set(target, { value, expires })
          return recent
        })
      } catch {
        // Aborts and temporary outages leave the local bucket available.
      }
    }, 150)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [range, target, cached])

  return cached?.value
}
