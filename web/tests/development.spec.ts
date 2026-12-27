import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFileSync,
  cpSync,
  globSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { expect, test } from '@playwright/test'

test('Vite replaces the sampler on server edits and route graph restarts', async () => {
  // Edit a private copy so the developer's running Vite server never sees our changes.
  const directory = mkdtempSync(join(tmpdir(), 'wattsup-dev-'))
  const root = join(directory, 'app')
  symlinkSync(resolve('node_modules'), join(directory, 'node_modules'), 'junction')

  const files = [
    'app',
    'server',
    'routes',
    'package.json',
    'site.example.json',
    ...globSync('*.ts'),
  ]
  for (const path of files) cpSync(path, join(root, path), { recursive: true })

  // Keep monitoring real, but observe the lifetime of each database connection.
  writeFileSync(
    join(root, 'server/postgres.ts'),
    `
    export function createSource() {
      console.info('source opened')
      return {
        poll: async () => [],
        observation: () => null,
        close: () => console.info('source closed')
      }
    }
  `,
  )

  const server = spawn('vite', ['--host', '127.0.0.1', '--port', '0'], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      SITE_FILE: 'site.example.json',
      STATE_DIRECTORY: test.info().outputPath('state'),
      DATABASE_URL: 'unused',
      DELIVERY: 'dry-run',
    },
  })

  let log = ''
  server.stdout.on('data', (chunk) => (log += chunk))
  server.stderr.on('data', (chunk) => (log += chunk))

  try {
    const url = /http:\/\/127\.0\.0\.1:\d+/
    await expect.poll(() => log).toMatch(url)
    const origin = log.match(url)![0]
    const sources = () => log.match(/source (opened|closed)/g)

    async function lookup(path: string) {
      const result = await fetch(origin + path + '?range=5m&at=1')
      expect(result.headers.get('cache-control')).toBe('no-store')
      expect(await result.json()).toBeNull()
    }

    await lookup('/observation')
    await lookup('/wattsup/observation')
    expect(sources()).toEqual(['source opened'])

    appendFileSync(join(root, 'server/telemetry.server.ts'), '\n// Edit a server dependency\n')
    const reloaded = ['source opened', 'source closed', 'source opened']
    await expect.poll(sources).toEqual(reloaded)

    const routes = join(root, 'routes.ts')
    const alias = "route('lookup', './routes/observation.api.ts'),"
    writeFileSync(routes, readFileSync(routes, 'utf8').replace('...api,', '...api,' + alias))

    await expect.poll(() => log).toContain('server restarted')
    await lookup('/lookup')
    expect(sources()).toEqual([...reloaded, 'source closed', 'source opened'])
  } finally {
    if (server.kill('SIGTERM')) await once(server, 'exit')
    rmSync(directory, { recursive: true, force: true })
  }
})
