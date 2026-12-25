import type { Snapshot } from '../../model'

import { Header } from './Header'
import { History } from './History'
import { Readings } from './Readings'
import { Summary } from './Summary'

import './theme.css'

interface Props {
  snapshot: Snapshot
  now: number
  reconnecting: boolean
}

export function Dashboard({ snapshot, now, reconnecting }: Props) {
  const { reading, grid, history, timeZone } = snapshot
  const stale = !reading || now - reading.at > snapshot.staleMs
  const end = reading?.at ?? grid.lastGood ?? history.at(-1)?.at ?? now
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, timeStyle: 'short' })

  return (
    <main
      className="mx-auto w-1920 px-64 font-sans leading-none whitespace-nowrap text-ink
        narrow:w-880 narrow:px-32 narrow:pb-48"
    >
      <Header
        snapshot={snapshot}
        now={now}
        stale={stale}
        reconnecting={reconnecting}
        clock={clock}
      />

      <Readings snapshot={snapshot} stale={stale} clock={clock} />

      <div className="mt-42 grid grid-cols-[1196fr_534fr] gap-62 narrow:grid-cols-1">
        <History
          history={history}
          outages={grid.outages}
          end={end}
          stale={stale}
          clock={clock}
        />

        <Summary
          history={history}
          soc={reading?.soc ?? null}
          today={snapshot.today}
          end={end}
          stale={stale}
          clock={clock}
        />
      </div>
    </main>
  )
}
