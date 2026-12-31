import { addDays, evening, hour, localDay, minute, nextEvening } from './clock'
import { issue, prepare } from './issue'
import { refreshPreviews } from './preview'
import { settle } from './settle'
import type { Site } from './solar'
import { loadSite, pending } from './store'

export function jobs(site: Site) {
  let lastFetch = 0
  let lastScore = 0
  let completed = 0
  let nextPreview = 0
  let refreshing = false

  return async function tick() {
    const at = Date.now()
    const today = localDay(at)
    const start = evening(today)
    const until = start - at

    // A slow provider must never block the 22:55 snapshot.
    if (until > 0 && until <= 5 * minute) {
      if (completed !== start && (await issue(site, start))) completed = start
      return
    }
    if (until > 5 * minute && until <= 30 * minute) {
      const slot = start - (until <= 7 * minute ? 7 : until <= 14 * minute ? 14 : 30) * minute
      if (slot > lastFetch) {
        lastFetch = slot
        void prepare(site, start).catch(() => console.warn('Prediction prefetch failed'))
      }
    }

    if ((until > 7 * minute || until <= 0) && at >= nextPreview && !refreshing) {
      refreshing = true
      nextPreview = Math.min(at + 5 * minute, until > 0 ? start : Infinity)
      void refreshPreviews(site, nextEvening(at))
        .catch(() =>
          console.warn('Prediction preview failed. Check telemetry and weather access.'),
        )
        .finally(() => {
          refreshing = false
        })
    }

    if ((until <= -15 * minute || until >= 16 * hour) && at - lastScore >= hour) {
      lastScore = at
      const last = until < 0 ? today : addDays(today, -1)
      for (const day of await pending(last))
        await settle(site, day, at).catch(() => console.warn('Prediction scoring failed', day))
    }
  }
}

const state = globalThis as typeof globalThis & { wattsupPredictionsStarted?: boolean }

export function startPredictionScheduler() {
  if (state.wattsupPredictionsStarted) return
  state.wattsupPredictionsStarted = true
  let tick: ReturnType<typeof jobs> | undefined
  let warning = 0

  async function run() {
    try {
      if (!tick) {
        tick = jobs(await loadSite())
        console.info('Private prediction scheduler started')
      }
      await tick()
    } catch {
      if (Date.now() >= warning) {
        // Errors can include database values or a private forecast URL.
        console.error(
          tick
            ? 'Prediction job failed. Check telemetry freshness and prediction grants. Retrying.'
            : 'Prediction startup failed. Check prediction grants and private site calibration. Retrying.',
        )
        warning = Date.now() + 5 * minute
      }
    }
    setTimeout(run, 15_000).unref()
  }
  void run()
}
