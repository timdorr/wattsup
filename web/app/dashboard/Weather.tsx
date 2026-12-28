import { memo, useEffect, useState } from 'react'

// On a phone, a swipe over the map would pan it and trap the page. A tap hands
// control to the map until the viewer scrolls again.
function TouchGuard() {
  const [active, setActive] = useState(false)

  useEffect(() => {
    if (!active) return

    function release() {
      setActive(false)
    }

    window.addEventListener('scroll', release, { once: true })
    document.addEventListener('pointerdown', release, { once: true })
    return () => {
      window.removeEventListener('scroll', release)
      document.removeEventListener('pointerdown', release)
    }
  }, [active])

  if (active) return null

  return (
    <button
      type="button"
      className="absolute inset-0 hidden touch-pan-y touch-pinch-zoom place-items-start p-24 pt-90
        focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-home
        narrow:pointer-coarse:grid"
      onClick={() => setActive(true)}
    >
      <span className="rounded-full bg-canvas/85 px-24 py-14 text-caption text-ink">
        Tap to use map
      </span>
    </button>
  )
}

export const Weather = memo(function Weather({ url }: { url: string }) {
  return (
    <div
      className="relative min-h-0 flex-1 overflow-hidden rounded-[1.125rem] bg-line/30
        ring-1 ring-line narrow:mt-48 narrow:h-[clamp(250px,72vw,350px)] narrow:flex-none
        narrow:rounded-xl"
    >
      <iframe
        title="Windy satellite map"
        src={url}
        className="absolute inset-0 size-full border-0"
        sandbox="allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox"
      />

      <TouchGuard />
    </div>
  )
})
