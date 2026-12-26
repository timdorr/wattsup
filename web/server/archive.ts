import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { type ArchivedBlock, archiveStart, block } from './history.ts'
import type { Site } from './site.ts'

// Only completed UTC hours older than the recent frame buffer go on disk.
// The cache is disposable. It never replaces the live feed or daily integration.
export function openArchive(directory: string, site: Site, database: string) {
  const path = join(directory, 'history')

  // Version 3 adds signed battery energy, coverage and boundary samples.
  const version = 3
  const profile = createHash('sha256')
    .update(
      JSON.stringify([
        version,
        database,
        site.solar,
        site.home,
        site.battery.register,
        site.battery.wattsPerUnit,
        site.battery.meters,
        site.grid,
        site.soc,
      ]),
    )
    .digest('hex')

  async function read(at: number): Promise<ArchivedBlock[] | undefined> {
    try {
      const page = JSON.parse(await readFile(join(path, at + '.json'), 'utf8'))
      if (page.profile !== profile || page.buckets.length !== 12) return
      const valid = page.buckets.every(
        (entry: ArchivedBlock, i: number) =>
          entry.chart.at === at + i * block &&
          Number.isFinite(entry.battery.wattHours) &&
          Number.isFinite(entry.battery.coveredMs),
      )

      return valid ? page.buckets : undefined
    } catch {
      return
    }
  }

  async function save(at: number, buckets: ArchivedBlock[]) {
    const file = join(path, at + '.json')
    await writeFile(file + '.tmp', JSON.stringify({ profile, buckets }), { mode: 0o600 })
    await rename(file + '.tmp', file)
  }

  async function trim(now: number) {
    await mkdir(path, { recursive: true, mode: 0o700 })
    const oldest = archiveStart(now)
    for (const file of await readdir(path)) {
      const match = /^(\d+)\.json(?:\.tmp)?$/.exec(file)
      if (match && Number(match[1]) < oldest) await unlink(join(path, file))
    }
  }

  return { read, save, trim }
}
