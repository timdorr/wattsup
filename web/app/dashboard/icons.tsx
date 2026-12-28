const shapes = {
  solar: (
    <>
      <circle cx="12" cy="12" r="5" />
      <path d="M20 12h3M1 12h3M12 1v3M12 20v3M6.3 6.3 4.2 4.2M17.7 6.3l2.1-2.1M6.3 17.7l-2.1 2.1M17.7 17.7l2.1 2.1" />
    </>
  ),
  home: <path d="M2 10 12 1.8 22 10M4 9v12.5h6V14h4v7.5h6V9" />,
  battery: (
    <>
      <rect x=".8" y="5.3" width="19.4" height="13.4" rx="2.5" />
      <path d="M23 10v4M4.5 9v6M8 9v6M11.5 9v6" />
    </>
  ),
  grid: <path d="M5 22 12 1.6 19 22M4 9V7h16v2M2 15v-2h20v2M7 20l9-7M17 20l-9-7" />,

  target: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 1v4M12 19v4M1 12h4M19 12h4" />
    </>
  ),
  check: <path d="m4 12 5 5L20 6" />,
  warning: <path d="M1 21 12 2 23 21ZM12 10v4M12 17h.01" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M12 6v6l4 2" />
    </>
  ),
  up: <path d="M12 21V3M5 10l7-7 7 7" />,
  down: <path d="M12 3v18M5 14l7 7 7-7" />,
}

export function Icon({ name, className }: { name: keyof typeof shapes; className: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {shapes[name]}
    </svg>
  )
}
