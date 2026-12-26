import { memo, useEffect, useRef, useState } from 'react'

// On phones a swipe over Windy's map normally pans it and traps the page.
// Let a tap hand control to Windy until the viewer scrolls the page again.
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
  const frame = useRef<HTMLIFrameElement>(null)
  const [blocked, setBlocked] = useState(false)

  useEffect(() => {
    // Cross-origin frames can fire load even on failure. Only replace the
    // frame when the browser explicitly reports that the embed was blocked.
    function onViolation(event: SecurityPolicyViolationEvent) {
      if (event.disposition !== 'enforce' || event.effectiveDirective !== 'frame-src') return
      const origin = new URL(url).origin
      if (event.blockedURI === origin || event.blockedURI.startsWith(origin + '/')) {
        setBlocked(true)
      }
    }

    // Attach the listener before the iframe can navigate, even on first load.
    document.addEventListener('securitypolicyviolation', onViolation)
    if (frame.current && frame.current.src !== url) frame.current.src = url

    return () => document.removeEventListener('securitypolicyviolation', onViolation)
  }, [url])

  return (
    <div
      className="relative min-h-0 flex-1 overflow-hidden rounded-[1.125rem] bg-line/30
        ring-1 ring-line narrow:mt-48 narrow:h-[clamp(250px,72vw,350px)] narrow:flex-none
        narrow:rounded-xl"
    >
      {blocked ? (
        <a
          className="grid h-full place-items-center text-legend text-home underline"
          href={url}
          target="_blank"
          rel="noreferrer"
        >
          Open satellite map on Windy
        </a>
      ) : (
        <>
          <iframe
            title="Windy satellite map"
            ref={frame}
            className="absolute inset-0 size-full border-0"
            sandbox="allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox"
            onError={() => setBlocked(true)}
          />

          <TouchGuard />
        </>
      )}
    </div>
  )
})
