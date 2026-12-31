// Administrator-only CLI. No HTTP routes or access to pending choices.
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'

import { validateSite } from './config.ts'
import { replay, type Input, type Replay } from './replay.ts'
import { summarize } from './report.ts'
import { seed } from './seed.ts'
import { openStore } from './store.ts'

async function* lines<T>() {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of input) yield JSON.parse(line) as T
}

const db = openStore()
try {
  const [task, dir, file] = process.argv.slice(2)
  if (task === 'seed' && dir && file) {
    const site = validateSite(JSON.parse(await readFile(file, 'utf8')))
    const count = await seed(db, site, dir)
    console.log('Imported training days', count)
  } else if (task === 'report') {
    const days = await db.report(dir)
    if (dir && !days.length) throw new Error('Not yet scored')
    console.log(dir ? JSON.stringify(days[0], null, 2) : summarize(days))
  } else if (task === 'replay' && dir) {
    const site = validateSite(JSON.parse(await readFile(dir, 'utf8')))
    for await (const row of replay(site, lines<Input>(), Date.now())) {
      if (!process.stdout.write(JSON.stringify(row) + '\n')) await once(process.stdout, 'drain')
    }
  } else if (task === 'backfill' && (!dir || dir === '--apply')) {
    console.log(await db.backfill(lines<Replay>(), dir === '--apply'))
  } else {
    console.error(
      'Use predictions seed HISTORY_DIRECTORY SITE_JSON, replay SITE_JSON, backfill [--apply] or report [YYYY-MM-DD]',
    )
    process.exitCode = 1
  }
} catch {
  console.error(
    'Private prediction task failed. Check site, inputs, dates and database grants.',
  )
  process.exitCode = 1
} finally {
  await db.close()
}
