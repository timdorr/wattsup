import type { Snapshot, Update } from '../model.ts'

const encoder = new TextEncoder()

function frame(snapshot: Snapshot, from: number | null = null) {
  const { history } = snapshot
  const event: Update = {
    ...snapshot,
    first: history[0]?.at ?? null,
    from,
    history: from === null ? history : history.filter((row) => row.at >= from),
  }

  return encoder.encode('data: ' + JSON.stringify(event) + '\n\n')
}

export function createEvents() {
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>()
  let previous = new Map<number, string>()

  function publish(snapshot: Snapshot) {
    if (!clients.size) return

    // Compare once per tick, independent of viewer count. The full snapshot
    // on every connection also repairs gaps after sleep and server restarts.
    const next = new Map<number, string>()
    let from: number | null = null
    for (const bucket of snapshot.history) {
      const serialized = JSON.stringify(bucket)
      next.set(bucket.at, serialized)
      if (previous.get(bucket.at) !== serialized) from ??= bucket.at
    }

    for (const at of previous.keys()) {
      if (!next.has(at) && at >= (snapshot.history[0]?.at ?? Infinity)) {
        from = Math.min(at, from ?? Infinity)
      }
    }
    previous = next

    const payload = frame(snapshot, from ?? snapshot.now + 1)

    for (const client of clients) {
      if ((client.desiredSize ?? 0) <= 0) {
        clients.delete(client)
        client.close()
        continue
      }

      client.enqueue(payload)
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
          clients.add(controller)
          controller.enqueue(frame(snapshot))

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
