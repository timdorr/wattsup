import { useMemo, useState } from 'react'

import type { Snapshot } from '../../model'
import type { RangeKey } from '../../ranges'

import { History } from './History'
import { Inspection } from './Inspection'
import { powerStatus } from './powerStatus'
import { Readings } from './Readings'
import { buildTraces } from './series'
import { Footer, IncidentBanner } from './Status'
import { BatteryLevel, Totals } from './Summary'
import { timeline } from './timeline'
import { Weather } from './Weather'

import './theme.css'

interface Props {
  snapshot: Snapshot
  weatherUrl?: string
  now: number
  reconnecting: boolean
  onRangeChange: (range: RangeKey) => void
  pendingRange: RangeKey | null
}

export function Dashboard({
  snapshot,
  weatherUrl,
  now,
  reconnecting,
  pendingRange,
  onRangeChange,
}: Props) {
  const { reading, grid, history, timeZone, range } = snapshot
  const [watchingSince] = useState(snapshot.now)
  const power = powerStatus(snapshot.recentPower, now, watchingSince)

  const stale = !reading || now - reading.at > snapshot.staleMs
  const socAt = reading?.socAt ?? reading?.at
  const staleSoc = stale || socAt === undefined || now - socAt > snapshot.staleMs
  const hidePrediction =
    staleSoc ||
    power.delayed.includes('battery') ||
    reconnecting ||
    reading?.soc == null ||
    pendingRange !== null

  const end = grid.lastGood ?? reading?.at ?? history.at(-1)?.at ?? now
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, timeStyle: 'short' })
  const status = { snapshot, now, power, stale, reconnecting, clock }
  const axis = timeline(range, end, timeZone)
  const traces = useMemo(
    () => buildTraces(history, axis.bucketMs, snapshot.chartGapMs, end),
    [history, axis.bucketMs, snapshot.chartGapMs, end],
  )

  const chart = {
    history,
    range,
    axis,
    traces,
    outages: grid.outages,
    stale,
    thresholds: snapshot.thresholds,
    sidebar: !weatherUrl,
  }

  return (
    <main
      className="mx-auto flex h-[calc(67.5rem+var(--spare))] w-1920 flex-col px-58 pb-48
        font-sans leading-none whitespace-nowrap text-ink tabular-nums
        narrow:h-auto narrow:w-full narrow:max-w-[46rem] narrow:px-32"
    >
      <IncidentBanner {...status} />

      <Readings snapshot={snapshot} now={now} stale={stale} clock={clock} power={power} />

      <div
        data-two-rows={chart.axis.twoRows}
        className={`mt-34 grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto]
          gap-x-52 narrow:contents
          ${weatherUrl ? 'grid-cols-[1100fr_652fr]' : 'grid-cols-[1196fr_556fr]'}`}
      >
        <Inspection
          key={range}
          range={range}
          history={history}
          end={end}
          timeZone={timeZone}
          traces={traces}
        >
          <BatteryLevel
            {...chart}
            stale={staleSoc}
            now={now}
            clock={clock}
            soc={reading?.soc ?? null}
            prediction={
              snapshot.prediction && hidePrediction
                ? { state: 'unavailable' }
                : snapshot.prediction
            }
          />

          <History
            {...chart}
            loading={snapshot.historyLoading}
            pendingRange={pendingRange}
            onRangeChange={onRangeChange}
          />
        </Inspection>

        {/* Only the plots reset their selection when the range changes.
            Keep Windy's browsing context and the viewer's pan and zoom intact. */}
        <aside
          className={`col-start-2 flex min-h-0 flex-col border-l border-line pl-43 narrow:contents
            ${weatherUrl ? 'row-span-2 row-start-1' : 'row-start-2'}`}
        >
          {weatherUrl && <Weather url={weatherUrl} />}

          <Totals
            dailyPower={snapshot.dailyPower}
            today={snapshot.today}
            end={end}
            stale={stale}
            clock={clock}
          />

          <Footer {...status} />
        </aside>
      </div>
    </main>
  )
}
