import { useEffect, useState } from 'react'

import { response } from '@reduxjs/waypoint'

import favicon from '../app/favicon.ico'
import { Predictions } from '../app/predictions/Predictions'
import type { PredictionPage } from '../app/predictions/types'
import { predictionHeaders } from '../server/predictions/access'
import { predictions } from '../server/predictions/page'

export async function loader() {
  return response(await predictions(), predictionHeaders)
}

export default function PredictionsRoute({ data }: Route.Props) {
  const [page, setPage] = useState<PredictionPage | null>(data)

  useEffect(() => {
    const controller = new AbortController()
    async function refresh() {
      try {
        const result = await fetch('/wattsup/predictions/data', {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        })
        if (!result.ok) throw new Error()
        setPage(await result.json())
      } catch {
        if (!controller.signal.aborted) setPage(null)
      }
    }
    const timer = setInterval(refresh, 60_000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [])

  return (
    <>
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>WattsUp / Predictions</title>
      <link rel="icon" href={favicon} sizes="16x16 32x32 48x48 64x64" />
      {page ? (
        <Predictions data={page} />
      ) : (
        <main className="p-32 text-muted" role="status">
          Predictions unavailable. Retrying in a minute.
        </main>
      )}
    </>
  )
}
