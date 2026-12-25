import { createServer } from 'node:http'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { createDelivery, type Outbox } from './delivery.ts'

const webhook =
  'https://hooks.slack.com/services/' + [1, 2, 3].map(() => crypto.randomUUID()).join('/')
const post = vi.fn<typeof fetch>()
let delivery: ReturnType<typeof createDelivery>
let outbox: Outbox

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', post)
  outbox = { pending: [], limitedUntil: 0 }
  delivery = createDelivery(outbox, () => {}, webhook)
})

afterEach(() => {
  delivery.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  post.mockReset()
})

test('timeout aborts a blocked request, allowing a retry after backoff', async () => {
  post.mockImplementationOnce(
    (_, options) =>
      new Promise((_, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('Timed out')))
      }),
  )
  post.mockResolvedValueOnce(new Response('ok'))

  delivery.enqueue('grid', 'Grid outage')
  delivery.flush()
  await vi.advanceTimersByTimeAsync(5_999)
  expect(post).toHaveBeenCalledOnce()

  await vi.advanceTimersByTimeAsync(1)
  expect(post).toHaveBeenCalledTimes(2)
  expect(outbox.pending).toEqual([])
})

test('obsolete notifications do not replay or overwrite a newer transition', async () => {
  post.mockResolvedValueOnce(new Response(null, { status: 503 }))
  post.mockResolvedValue(new Response('ok'))

  delivery.enqueue('grid', 'First outage')
  delivery.flush()
  delivery.enqueue('grid', 'Restored')
  delivery.enqueue('grid', 'Second outage')
  await vi.runAllTimersAsync()

  const requests = post.mock.calls.map(([, options]) => options?.body)
  expect(requests).toEqual([
    JSON.stringify({ text: 'First outage' }),
    JSON.stringify({ text: 'Second outage' }),
  ])
  expect(outbox.pending).toEqual([])
})

test('bounded retries report failure without leaking transport details', async () => {
  post.mockRejectedValue(new Error(webhook))
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})

  delivery.enqueue('data', 'Data unavailable')
  delivery.flush()
  await vi.runAllTimersAsync()

  expect(post).toHaveBeenCalledTimes(6)
  expect(outbox.pending).toEqual([])
  expect(log.mock.calls).toEqual([['Notification failed', 'data']])
})

test('a local webhook accepts Slack JSON and dry runs never deliver anything', async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  const localFetch = globalThis.fetch
  const requests: string[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push(body)
    response.end('ok')
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing local port')

  try {
    vi.stubGlobal('fetch', (_: string, options: RequestInit) =>
      localFetch('http://127.0.0.1:' + address.port, options),
    )

    const dry = createDelivery(outbox, () => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
    dry.enqueue('grid', 'Simulated opening')
    dry.flush()
    dry.close()

    delivery.enqueue('grid', 'Grid restored')
    delivery.flush()
    await vi.waitFor(() => expect(outbox.pending).toEqual([]))
    expect(requests).toEqual([JSON.stringify({ text: 'Grid restored' })])
  } finally {
    server.close()
  }
})
