import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, vi } from 'vitest'

import { createMonitor } from './incidents'

test('an outage survives a restart and data loss until measured exchange returns', () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), 'incident-'))
  const options = { site: 'Home', timeZone: 'UTC', staleMs: 8000, stateDirectory }
  const notices = vi.spyOn(console, 'info').mockImplementation(() => {})
  let monitor = createMonitor(options)

  function observe(first: number, last: number, grid: number | null) {
    for (let second = first; second <= last; second++) {
      const at = second * 1000
      monitor.observe({ at, solar: 1000, home: 2000, battery: 1000, soc: 79, grid }, at)
    }
    return monitor.status(last * 1000)
  }

  try {
    expect(observe(0, 0, 10).state).toBe('up')
    expect(observe(1, 10, 0).state).toBe('up')
    expect(observe(11, 11, 0)).toMatchObject({ state: 'down', since: 1000 })

    monitor.close()
    monitor = createMonitor(options)
    observe(12, 13, 0)
    monitor.observe(null, 43_000)
    expect(monitor.status(43_000)).toMatchObject({
      state: 'unknown',
      since: 1000,
      unavailableSince: 13_000,
    })

    const recovered = observe(44, 54, null)
    expect(recovered.unavailableSince).toBeNull()
    expect(recovered.since).toBe(1000)
    expect(observe(55, 65, -10)).toMatchObject({ state: 'up', since: null })
    expect(notices).toHaveBeenCalledTimes(4)
  } finally {
    monitor.close()
    notices.mockRestore()
    rmSync(stateDirectory, { recursive: true })
  }
})
