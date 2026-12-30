import { expect, test, vi } from 'vitest'

test('a write grant needs no login but excludes Funnel', async ({ onTestFinished }) => {
  vi.stubEnv('WATTSUP_COMMAND_DATABASE_URL', 'postgres://localhost/test')
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  const { canEditTarget } = await import('./target')
  const request = new Request('http://dashboard.example/wattsup')
  const caps = 'Tailscale-App-Capabilities'
  expect(canEditTarget(request)).toBe(false)

  for (const value of ['invalid', 'false', '"true"']) {
    request.headers.set(caps, `{"timdorr.com/cap/wattsup":[{"write":${value}}]}`)
    expect(canEditTarget(request)).toBe(false)
  }

  request.headers.set(caps, '{"timdorr.com/cap/wattsup":[{"write":true}]}')
  expect(canEditTarget(request)).toBe(true)

  request.headers.set('Tailscale-Funnel-Request', '?1')
  expect(canEditTarget(request)).toBe(false)
})
