import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Bucket } from '../model.ts'

import { archiveStart, block } from './history.ts'
import type { Site } from './site.ts'

// Only completed UTC hours older than the recent frame buffer go on disk.
// The cache is disposable. It never replaces the live feed or daily integration.
export function openArchive(directory: string, site: Site, database: string) {
  const path = join(directory, 'history')

  function fingerprint(version: number) {
    return createHash('sha256')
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
  }

  const profile = fingerprint(4)
  const legacy = fingerprint(3)

  async function read(at: number): Promise<Bucket[] | undefined> {
    try {
      const page = JSON.parse(await readFile(join(path, at + '.json'), 'utf8'))
      if (page.profile !== profile && page.profile !== legacy) return
      if (page.buckets.length !== 12) return

      // Version 3 stored a battery integral alongside each chart bucket.
      // All prediction windows now fit in recent memory.
      const buckets: Bucket[] =
        page.profile === legacy
          ? page.buckets.map((entry: { chart: Bucket }) => entry.chart)
          : page.buckets
      return buckets.every((bucket, i) => bucket.at === at + i * block) ? buckets : undefined
    } catch {
      return
    }
  }

  async function save(at: number, buckets: Bucket[]) {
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
