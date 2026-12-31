import { addDays, clock, evening, hour, localDay, minute } from './clock'
import { validateSite, siteId } from './config'
import { issue, prepare } from './issue'
import { refreshPreviews } from './preview'
import { settle } from './settle'
import type { Site } from './solar'
import { openStore, type Store } from './store'
import { snapshot } from './telemetry'

export function jobs(db: Store, site: Site, now = Date.now) {
  let lastFetch = 0
  let lastScore = 0
  let completed = 0
  let nextPreview = 0
  let refreshing = false
  return async function tick() {
    const at = now()
    const today = localDay(at)
    const start = evening(today)
    const until = start - at

    // Never queue a preview across the official capture window. The
    // three-hour per-model schedule survives restarts in the database.
    if ((until > 7 * minute || until <= 0) && at >= nextPreview && !refreshing) {
      refreshing = true
      nextPreview = Math.min(at + 5 * minute, until > 0 ? start : Infinity)
      void refreshPreviews(db, site, now)
        .catch(() =>
          console.warn(
            'Prediction preview failed. Check telemetry freshness and weather access.',
          ),
        )
        .finally(() => {
          refreshing = false
        })
    }

    if (until > 5 * minute && until <= 30 * minute) {
      const slot = start - (until <= 7 * minute ? 7 : until <= 14 * minute ? 14 : 30) * minute
      if (slot > lastFetch) {
        lastFetch = slot
        // A slow endpoint must not delay freezing SOC or a different provider.
        void prepare(db, site, start, now).catch(() =>
          console.warn('Prediction prefetch failed'),
        )
      }
    } else if (until > 0 && until <= 5 * minute && completed !== start) {
      if (await issue(db, site, start, snapshot, now)) completed = start
    } else if ((until <= -15 * minute || until >= 16 * hour) && at - lastScore >= hour) {
      lastScore = at
      const last = until < 0 ? today : addDays(today, -1)
      for (const day of await db.pending(last)) {
        await settle(db, site, day, at).catch(() =>
          console.warn('Prediction scoring failed', day),
        )
      }
    }
  }
}

const state = globalThis as typeof globalThis & { wattsupPredictionsStarted?: boolean }

export function startPredictionScheduler() {
  if (state.wattsupPredictionsStarted) return
  state.wattsupPredictionsStarted = true
  const db = openStore()
  let warning = 0
  let tick: ReturnType<typeof jobs> | undefined

  async function run() {
    try {
      if (!tick) {
        const site = validateSite(await db.site())
        const id = siteId(site)
        await db.checkSite(id)
        const at = Date.now()
        const tonight = evening(localDay(at))
        const first = clock(at < tonight ? tonight : clock(tonight).end).day
        await db.append(first, [{ kind: 'start', data: { site: id } }])
        tick = jobs(db, site)
        console.info('Private prediction scheduler started')
      }
      await tick()
    } catch {
      // Never include provider URLs, database values or pending choices.
      if (Date.now() >= warning) {
        console.error(
          tick
            ? 'Prediction job failed. Check telemetry freshness and prediction grants. Retrying.'
            : 'Prediction startup failed. Verify migration 20261230170000, table grants and private site seed. Retrying.',
        )
        warning = Date.now() + 5 * minute
      }
    }
    setTimeout(run, 15_000).unref()
  }
  void run()
}
