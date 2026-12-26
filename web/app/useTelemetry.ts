import { useEffect, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'

import type { Snapshot, Update } from '../model'
import { received, type AppState } from '../store'

// A response can be in flight while the old stream receives a newer reading.
// Adopt the requested chart without rolling back the independent live values.
export function displayedSnapshot(initial: Snapshot, live: Snapshot | null): Snapshot {
  if (!live || live.now < initial.now) return initial
  if (initial.range === live.range) return live

  const { range, history, historyLoading } = initial

  // The old stream's projection belongs to another window. Wait for the
  // first event in this range if the loader also missed a change in charge.
  const changed =
    initial.reading?.soc !== live.reading?.soc ||
    Math.sign(initial.reading?.battery ?? 0) !== Math.sign(live.reading?.battery ?? 0)
  const prediction: Snapshot['prediction'] =
    changed && initial.prediction ? { state: 'unavailable' } : initial.prediction

  return { ...live, range, history, historyLoading, prediction }
}

export function useTelemetry(initial: Snapshot) {
  const dispatch = useDispatch()
  const latestSnapshot = useSelector((state: AppState) => state.telemetry)
  const snapshot = displayedSnapshot(initial, latestSnapshot)
  const [now, setNow] = useState(initial.now)
  const [reconnecting, setReconnecting] = useState(false)

  useEffect(() => {
    const events = new URL(window.location.href)
    events.pathname = events.pathname.replace(/\/?$/, '/events')
    events.search = '?range=' + initial.range
    events.hash = ''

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
        if (event.range !== initial.range) return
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
      stream.onmessage = null
      stream.onerror = null
      stream.close()
      window.removeEventListener('online', resume)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [dispatch, initial])

  return {
    snapshot,
    now: Math.max(snapshot.now, now),
    reconnecting,
  }
}
