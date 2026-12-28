import { parseRange, rangeKeys, ranges, type RangeKey } from '../ranges'

export interface SelectorProps {
  range: RangeKey
  pendingRange: RangeKey | null
  loading: boolean
  onRangeChange: (range: RangeKey) => void
}

export function RangeSelector({ range, pendingRange, loading, onRangeChange }: SelectorProps) {
  const busy = pendingRange !== null || loading

  return (
    <div className="relative ml-auto">
      <select
        aria-label="History range"
        value={pendingRange ?? range}
        onChange={(event) => onRangeChange(parseRange(event.currentTarget.value))}
        className="h-54 w-268 min-h-[44px] cursor-pointer appearance-none rounded-xl
          border border-line bg-surface pl-21 pr-43 text-caption font-normal text-label
          hover:border-muted focus-visible:outline-2 focus-visible:outline-home
          narrow:w-auto narrow:rounded-lg narrow:pl-20 narrow:pr-50 narrow:text-meta"
      >
        {rangeKeys.map((key) => (
          <option key={key} value={key}>
            {ranges[key].label}
          </option>
        ))}
      </select>

      <svg
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-17 size-26 -translate-y-1/2 text-muted"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        {busy ? (
          <circle
            cx="10"
            cy="10"
            r="8"
            strokeDasharray="34 20"
            className="origin-center motion-safe:animate-spin"
          />
        ) : (
          <path d="m4 7 6 6 6-6" />
        )}
      </svg>

      {busy && (
        <span role="status" className="sr-only">
          Loading history…
        </span>
      )}
    </div>
  )
}
