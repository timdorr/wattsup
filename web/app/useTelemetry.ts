import { useEffect, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'

import type { Snapshot, Update } from '../model'
import { received, type AppState } from '../store'

export function useTelemetry(initial: Snapshot) {
  const dispatch = useDispatch()
  const snapshot = useSelector((state: AppState) => state.telemetry) ?? initial
  const [now, setNow] = useState(initial.now)
  const [reconnecting, setReconnecting] = useState(false)

  useEffect(() => {
    if (initial.demo) return

    const events = window.location.pathname.replace(/\/?$/, '/events')
    let stream: EventSource
    let lastEvent = Date.now()
    let latest: number | null = null
    let offset = initial.now - lastEvent

    function connect() {
      if (stream) {
        stream.onmessage = null
        stream.onerror = null
        stream.close()
      }

      stream = new EventSource(events)
      stream.onerror = () => setReconnecting(true)
      stream.onmessage = (message) => {
        const event: Update = JSON.parse(message.data)
        if (event.now < initial.now || (latest !== null && event.now <= latest)) return

        latest = event.now
        lastEvent = Date.now()

        // Queued events after a network interruption cannot turn back the
        // freshness clock. Account for client clock skew with the fastest frame.
        offset = Math.max(offset, event.now - lastEvent)
        setNow(lastEvent + offset)
        setReconnecting(false)
        dispatch(received(event))
      }
    }

    // Timers can be suspended while casting. Measure actual elapsed wall
    // time and refresh the entire window on resume, even if TCP looks open.
    function check() {
      const time = Date.now()
      setNow(time + offset)

      if (time - lastEvent > 5000) {
        setReconnecting(true)
        lastEvent = time
        connect()
      }
    }

    function resume() {
      setNow(Date.now() + offset)
      connect()
    }

    connect()
    const timer = setInterval(check, 1000)
    window.addEventListener('online', resume)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)

    return () => {
      clearInterval(timer)
      stream.close()
      window.removeEventListener('online', resume)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [dispatch, initial])

  return { snapshot, now, reconnecting }
}
