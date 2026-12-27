import type { Snapshot, Update } from '../app/model'
import type { RangeKey } from '../app/ranges'

const encoder = new TextEncoder()
const clients = new Map<ReadableStreamDefaultController<Uint8Array>, RangeKey>()
const previous = new Map<RangeKey, ReturnType<typeof signatures>>()

function signatures({ history, dailyPower }: Snapshot) {
  return {
    chart: new Map(history.map((bucket) => [bucket.at, JSON.stringify(bucket)])),
    daily: new Map(dailyPower.map((point) => [point.at, JSON.stringify(point)])),
  }
}

function frame(snapshot: Snapshot, initial = false) {
  const { range, history, dailyPower } = snapshot
  const first = history[0]?.at ?? null
  const before = previous.get(range)
  const event: Update = { ...snapshot, reset: true, first }

  // A new viewer always gets a full frame. Don't move the baseline for
  // existing viewers until we publish the next shared update.
  if (!initial || !before) {
    const next = signatures(snapshot)
    previous.set(range, next)

    // An earlier start means backfill. A new daily series means midnight.
    const start = before?.chart.keys().next().value
    const sameDay = before?.daily.keys().next().value === dailyPower[0]?.at
    if (before && start !== undefined && first !== null && first >= start && sameDay) {
      event.reset = false
      event.history = history.filter(({ at }) => before.chart.get(at) !== next.chart.get(at))
      event.dailyPower = dailyPower.filter(
        ({ at }) => before.daily.get(at) !== next.daily.get(at),
      )
    }
  }

  return encoder.encode('data: ' + JSON.stringify(event) + '\n\n')
}

export function publish(snapshot: (range: RangeKey) => Snapshot) {
  const messages = new Map<RangeKey, Uint8Array>()

  for (const [client, range] of clients) {
    if ((client.desiredSize ?? 0) <= 0) {
      clients.delete(client)
      client.close()
      continue
    }

    let message = messages.get(range)
    if (!message) {
      message = frame(snapshot(range))
      messages.set(range, message)
    }

    client.enqueue(message)
  }
}

export function subscribe(signal: AbortSignal, initial: Snapshot) {
  if (clients.size >= 64) return null

  let client: ReadableStreamDefaultController<Uint8Array>

  function disconnect() {
    signal.removeEventListener('abort', disconnect)
    if (clients.delete(client) && signal.aborted) client.close()
  }

  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        client = controller
        clients.set(client, initial.range)
        client.enqueue(frame(initial, true))

        if (signal.aborted) disconnect()
        else signal.addEventListener('abort', disconnect, { once: true })
      },
      cancel: disconnect,
    },
    { highWaterMark: 3 },
  )
}

export function close() {
  for (const client of clients.keys()) client.close()
  clients.clear()
  previous.clear()
}
