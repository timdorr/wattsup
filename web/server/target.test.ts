import { expect, test, vi } from 'vitest'

test('a tagged device needs a trusted Serve grant, without a user login', async ({
  onTestFinished,
}) => {
  const key = 'x'.repeat(32)
  vi.stubEnv('HOST', '127.0.0.1')
  vi.stubEnv('WATTSUP_PROXY_KEY', key)
  vi.stubEnv('WATTSUP_ORIGIN', 'https://dashboard.example')
  vi.stubEnv('WATTSUP_COMMAND_DATABASE_URL', 'postgres://localhost/test')
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })

  const { canEditTarget } = await import('./target')
  const request = new Request('http://dashboard.example/wattsup')
  const caps = 'Tailscale-App-Capabilities'
  request.headers.set(caps, '{"timdorr.com/cap/wattsup":[{"write":true}]}')
  expect(canEditTarget(request)).toBe(false)

  request.headers.set('X-WattsUp-Proxy-Key', key)
  expect(canEditTarget(request)).toBe(true)

  request.headers.set('Tailscale-Funnel-Request', '?1')
  expect(canEditTarget(request)).toBe(false)
  request.headers.delete('Tailscale-Funnel-Request')

  request.headers.set(caps, '{"timdorr.com/cap/wattsup":[{"write":"true"}]}')
  expect(canEditTarget(request)).toBe(false)
})
