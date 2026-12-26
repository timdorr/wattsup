import type { Snapshot, Update } from '../model.ts'
import type { RangeKey } from '../ranges.ts'

const encoder = new TextEncoder()

type Client = ReadableStreamDefaultController<Uint8Array>

function frame(
  snapshot: Snapshot,
  reset: boolean,
  history = snapshot.history,
  dailyPower = snapshot.dailyPower,
) {
  const event: Update = {
    ...snapshot,
    first: snapshot.history[0]?.at ?? null,
    reset,
    history,
    dailyPower,
  }

  return encoder.encode('data: ' + JSON.stringify(event) + '\n\n')
}

function signatures(snapshot: Snapshot) {
  return {
    chart: new Map(snapshot.history.map((bucket) => [bucket.at, JSON.stringify(bucket)])),
    daily: new Map(snapshot.dailyPower.map((point) => [point.at, JSON.stringify(point)])),
  }
}

function changes(
  snapshot: Snapshot,
  before: ReturnType<typeof signatures> | undefined,
  next: ReturnType<typeof signatures>,
) {
  // Backfill can move the visible window backwards on startup. Midnight
  // replaces yesterday's entire set of daily points.
  const first = before?.chart.keys().next().value
  const newDay = before?.daily.keys().next().value !== snapshot.dailyPower[0]?.at
  if (!before || first === undefined || snapshot.history[0]?.at < first || newDay) {
    return frame(snapshot, true)
  }

  const history = snapshot.history.filter(
    (bucket) => before.chart.get(bucket.at) !== next.chart.get(bucket.at),
  )
  const daily = snapshot.dailyPower.filter(
    (point) => before.daily.get(point.at) !== next.daily.get(point.at),
  )
  return frame(snapshot, false, history, daily)
}

export function createEvents() {
  const clients = new Map<Client, RangeKey>()
  const previous = new Map<RangeKey, ReturnType<typeof signatures>>()

  function publish(snapshotFor: (range: RangeKey) => Snapshot) {
    // Each subscribed range needs at most one diff and one encoded message,
    // even if many clients are looking at the same chart.
    const messages = new Map<RangeKey, Uint8Array>()

    for (const [client, range] of clients) {
      if ((client.desiredSize ?? 0) <= 0) {
        clients.delete(client)
        client.close()
        continue
      }

      let message = messages.get(range)
      if (!message) {
        const snapshot = snapshotFor(range)
        const before = previous.get(range)
        const next = signatures(snapshot)
        previous.set(range, next)

        message = changes(snapshot, before, next)
        messages.set(range, message)
      }

      client.enqueue(message)
    }
  }

  function connect(signal: AbortSignal, snapshot: Snapshot): Response {
    if (clients.size >= 64) return new Response(null, { status: 503 })

    let disconnect: () => void
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          disconnect = () => {
            if (clients.delete(controller) && signal.aborted) controller.close()
            signal.removeEventListener('abort', disconnect)
          }

          if (!previous.has(snapshot.range)) previous.set(snapshot.range, signatures(snapshot))
          clients.set(controller, snapshot.range)
          controller.enqueue(frame(snapshot, true))

          if (signal.aborted) disconnect()
          else signal.addEventListener('abort', disconnect, { once: true })
        },
        cancel() {
          disconnect()
        },
      },
      { highWaterMark: 3 },
    )

    return new Response(body, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store, no-transform',
        'X-Accel-Buffering': 'no',
      },
    })
  }

  return { publish, connect }
}
