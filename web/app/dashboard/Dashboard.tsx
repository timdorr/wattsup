import type { Snapshot } from '../../model'
import type { RangeKey } from '../../ranges'

import { Header } from './Header'
import { History } from './History'
import { Inspection } from './Inspection'
import { Readings } from './Readings'
import { BatteryLevel, Totals } from './Summary'
import { timeline } from './timeline'

import './theme.css'

interface Props {
  snapshot: Snapshot
  now: number
  reconnecting: boolean
  onRangeChange: (range: RangeKey) => void
  pendingRange: RangeKey | null
}

export function Dashboard({ snapshot, now, reconnecting, pendingRange, onRangeChange }: Props) {
  const { reading, grid, history, timeZone, range } = snapshot
  const stale = !reading || now - reading.at > snapshot.staleMs
  const socAt = reading?.socAt ?? reading?.at
  const staleSoc = stale || socAt === undefined || now - socAt > snapshot.staleMs
  const hidePrediction =
    staleSoc || reconnecting || reading?.soc == null || pendingRange !== null

  const showMargin =
    !hidePrediction &&
    snapshot.prediction?.state === 'discharging' &&
    !!snapshot.prediction.gridCharge

  const end = grid.lastGood ?? reading?.at ?? history.at(-1)?.at ?? now
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, timeStyle: 'short' })
  const chart = {
    history,
    range,
    axis: timeline(range, end, timeZone),
    stale,
    gapMs: snapshot.chartGapMs,
    thresholds: snapshot.thresholds,
  }

  return (
    <main
      className="mx-auto w-1920 px-64 font-sans leading-none whitespace-nowrap text-ink
        tabular-nums narrow:w-full narrow:max-w-[46rem] narrow:px-32 narrow:pb-48"
    >
      <Header
        snapshot={snapshot}
        now={now}
        stale={stale}
        reconnecting={reconnecting}
        clock={clock}
      />

      <Readings snapshot={snapshot} stale={stale} clock={clock} />

      <Inspection
        key={range}
        range={range}
        history={history}
        end={end}
        timeZone={timeZone}
        gapMs={chart.gapMs}
      >
        <div
          data-margin={showMargin}
          data-two-rows={chart.axis.twoRows}
          className="mt-42 grid grid-cols-[1196fr_534fr] grid-rows-[min-content_1fr]
          gap-x-62 narrow:grid-cols-1 narrow:grid-rows-none"
        >
          <BatteryLevel
            {...chart}
            stale={staleSoc}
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
            outages={grid.outages}
            loading={snapshot.historyLoading}
            pendingRange={pendingRange}
            onRangeChange={onRangeChange}
          />

          <Totals
            dailyPower={snapshot.dailyPower}
            today={snapshot.today}
            end={end}
            stale={stale}
            clock={clock}
          />
        </div>
      </Inspection>
    </main>
  )
}
