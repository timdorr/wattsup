import { expect, test, vi } from 'vitest'

import { startRuntime } from '../runtime.server.ts'

test('startup fails before opening resources when site configuration is missing', () => {
  vi.stubEnv('SITE_FILE', undefined)
  try {
    expect(() => startRuntime()).toThrow('Missing SITE_FILE')
  } finally {
    vi.unstubAllEnvs()
  }
})
