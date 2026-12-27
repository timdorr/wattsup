import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { globSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'

import { expect, test } from '@playwright/test'

test('the standalone server monitors without viewers and drains active streams on exit', async () => {
  // Reject each connection locally so the real sampler sees a persistent database failure.
  let polls = 0
  const database = createServer((socket) => {
    polls++
    socket.destroy()
  })

  database.listen(0, '127.0.0.1')
  await once(database, 'listening')
  const address = database.address()
  if (!address || typeof address === 'string') throw new Error('Missing database port')

  const server = spawn('waypoint-server', {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: '0',
      DATABASE_URL: `postgres://test@127.0.0.1:${address.port}/test`,
      SITE_FILE: 'site.example.json',
      STATE_DIRECTORY: test.info().outputPath('state'),
      UNAVAILABLE_MS: '100',
      DELIVERY: 'dry-run',
    },
  })

  let log = ''
  server.stdout.on('data', (chunk) => (log += chunk))
  server.stderr.on('data', (chunk) => (log += chunk))

  try {
    // Do not even probe readiness over HTTP until the incident has opened.
    await expect
      .poll(() => log, { intervals: [100], timeout: 10_000 })
      .toContain('Solar monitoring data unavailable')
    const origin = log.match(/Listening at (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
    expect(origin).toBeDefined()

    const status = await fetch(origin + '/api/v1/status')
    expect(status.status).toBe(503)
    expect(status.headers.get('cache-control')).toBe('no-store')
    expect(await status.json()).toEqual({ error: 'No measurement yet' })

    const missing = await fetch(origin + '/wattsup/observation?range=1h&at=1')
    expect(missing.status).toBe(200)
    expect(await missing.json()).toBeNull()

    const events = origin + '/wattsup/events'
    const head = await fetch(events, { method: 'HEAD' })
    expect(head.headers.get('content-type')).toContain('text/event-stream')
    expect(head.headers.get('cache-control')).toBe('no-store, no-transform')
    expect(head.headers.get('x-accel-buffering')).toBe('no')
    expect(head.body).toBeNull()

    // HEAD must leave all 64 slots available. Cancelling the viewers must return them.
    const viewers = await Promise.all(Array.from({ length: 64 }, () => fetch(events)))
    expect(viewers.every((viewer) => viewer.ok)).toBe(true)
    expect((await fetch(events)).status).toBe(503)
    await Promise.all(viewers.map((viewer) => viewer.body?.cancel()))

    const disconnected = polls
    await expect.poll(() => polls, { intervals: [100] }).toBeGreaterThan(disconnected)
    const stream = await fetch(events)
    expect(stream.ok).toBe(true)

    const exit = once(server, 'exit')
    server.kill('SIGTERM')
    expect(await exit).toEqual([0, null])
    expect(await stream.text()).toContain('data: ')
    expect(log.match(/Telemetry query failed/g)).toHaveLength(1)
    expect(log.match(/Dry run:/g)).toHaveLength(1)
  } finally {
    server.kill('SIGKILL')
    database.close()
  }
})

test('the production browser bundle contains no database or notification code', () => {
  const scripts = globSync('dist/client/**/*.js')
  const serverOnly =
    /DATABASE_URL|SLACK_WEBHOOK_URL|STATE_DIRECTORY|public\.metrics|hooks\.slack\.com/

  expect(scripts.length).toBeGreaterThan(0)

  for (const file of scripts) {
    const source = readFileSync(file, 'utf8')
    expect(source.match(serverOnly)?.[0], file).toBeUndefined()
  }
})
