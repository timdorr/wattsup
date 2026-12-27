interface Message {
  kind: 'data' | 'grid'
  text: string
  failures: number
  readyAt: number
}

export interface Outbox {
  pending: Message[]
  limitedUntil: number
}

type Result = 'sent' | 'rejected' | { retryAfterMs: number }

async function send(webhook: string, text: string, signal: AbortSignal): Promise<Result> {
  const response = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
    redirect: 'error',
    signal,
  })

  await response.body?.cancel()
  if (response.ok) return 'sent'

  if (response.status === 429) {
    const seconds = Number(response.headers.get('Retry-After'))
    return { retryAfterMs: Number.isFinite(seconds) ? Math.max(1, seconds) * 1000 : 1000 }
  }

  if (response.status >= 500 || response.status === 408) return { retryAfterMs: 0 }
  return 'rejected'
}

const retryDelays = [1_000, 4_000, 16_000, 60_000, 300_000]

export function createDelivery(
  outbox: Outbox,
  save: () => void,
  webhook: string | undefined,
  isCurrent: (kind: Message['kind']) => boolean,
) {
  if (
    webhook &&
    !/^https:\/\/hooks\.slack\.com\/services\/[\w-]+\/[\w-]+\/[\w-]+$/.test(webhook)
  ) {
    throw new Error('Invalid Slack webhook')
  }

  let timer: NodeJS.Timeout | undefined
  let active: AbortController | undefined
  let closed = false

  // A dry run must never leave work for a later live deployment.
  if (!webhook && outbox.pending.length) {
    outbox.pending = []
    save()
  }

  function enqueue(kind: Message['kind'], text: string) {
    if (!webhook) {
      console.info('Dry run:', text)
      return
    }

    // During a prolonged failure only the latest transition of each kind matters.
    outbox.pending = outbox.pending.filter((message) => message.kind !== kind)
    outbox.pending.push({ kind, text, failures: 0, readyAt: 0 })
  }

  async function flush() {
    if (closed || active || !webhook) return
    clearTimeout(timer)

    const [message] = outbox.pending
      .filter((item) => isCurrent(item.kind))
      .sort((a, b) => a.readyAt - b.readyAt)
    if (!message) return

    const delay = Math.max(message.readyAt, outbox.limitedUntil) - Date.now()
    if (delay > 0) {
      timer = setTimeout(flush, Math.min(delay, 2_147_483_647))
      return
    }

    active = new AbortController()
    const signal = AbortSignal.any([active.signal, AbortSignal.timeout(5000)])

    // Transport errors may include the webhook URL. Never log them.
    const result = await send(webhook, message.text, signal).catch(() => ({ retryAfterMs: 0 }))
    active = undefined
    if (closed) return

    const retry = typeof result === 'object'
    if (retry && result.retryAfterMs) {
      outbox.limitedUntil = Date.now() + result.retryAfterMs
    }

    // The incident may have changed while the request was in flight.
    const retryDelay = retryDelays[message.failures]
    if (retry && retryDelay !== undefined) {
      message.failures++
      message.readyAt = Date.now() + retryDelay
    } else {
      outbox.pending = outbox.pending.filter((item) => item !== message)
      if (result !== 'sent') console.warn('Notification failed', message.kind)
    }

    save()
    void flush()
  }

  function close() {
    closed = true
    clearTimeout(timer)
    active?.abort()
  }

  return { enqueue, flush, close }
}
