import type { ActionArgs } from '@reduxjs/waypoint'
import { expect, test, vi } from 'vitest'

const query = vi.hoisted(() => vi.fn())
vi.mock('postgres', () => ({ default: () => query }))
vi.mock('./dashboard', () => ({ schedule: vi.fn() }))

test('public reads do not grant write access even with a forged Funnel capability', async ({
  onTestFinished,
}) => {
  vi.stubEnv('WATTSUP_COMMAND_DATABASE_URL', 'synthetic')
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const { setTarget } = await import('./target')
  const { schedule } = await import('./dashboard')

  const origin = 'https://dashboard.example'
  const headers = new Headers({ Origin: origin })
  for (const funnel of [false, true]) {
    if (funnel) {
      headers.set('Tailscale-Funnel-Request', '?1')
      headers.set('Tailscale-App-Capabilities', '{"timdorr.com/cap/wattsup":[{"write":true}]}')
    }
    const request = new Request(origin + '/wattsup', { method: 'POST', headers })
    const result = await setTarget({ target: 55, expected: 60 }, { request } as ActionArgs)
    expect(result).toBeInstanceOf(Response)
    expect(result).toMatchObject({ status: 403 })
  }
  expect(schedule).not.toHaveBeenCalled()
  expect(query).not.toHaveBeenCalled()
})
