/**
 * Icon — the shared inline-SVG registry (DS 2.0). Consolidates the nav
 * glyphs previously local to Layout.jsx (overview/valuation/market/
 * insights/health, same 18-grid paths) plus the small UI set drawn from the
 * existing chrome (search from NeighborhoodTable, the collapse chevron, the
 * banner warning triangle, the toast status glyphs) so every consumer draws
 * from one stroke vocabulary: currentColor, 1.5 stroke, round caps.
 *
 *   <Icon name="search" />
 *   <Icon name="close" size={13} strokeWidth={1.7} />
 *
 * Decorative by contract (aria-hidden): the owning control always carries
 * its own accessible name. An unknown `name` renders nothing — keep the
 * registry key and the call site in step.
 */

/* 18×18 grid, 1.5 stroke, round caps — the Layout.jsx NAV_ICON geometry. */
const PATHS = {
  overview: (
    <>
      <rect x="2.5" y="2.5" width="5.5" height="5.5" rx="1" />
      <rect x="10" y="2.5" width="5.5" height="5.5" rx="1" />
      <rect x="2.5" y="10" width="5.5" height="5.5" rx="1" />
      <rect x="10" y="10" width="5.5" height="5.5" rx="1" />
    </>
  ),
  valuation: (
    <>
      <path d="M15.44 10.06l-5.38 5.38a1.5 1.5 0 0 1-2.12 0L1.5 9V1.5H9l6.44 6.44a1.5 1.5 0 0 1 0 2.12z" />
      <circle cx="5.25" cy="5.25" r="0.9" />
    </>
  ),
  market: (
    <>
      <path d="M15.75 7.5c0 5.25-6.75 9.75-6.75 9.75s-6.75-4.5-6.75-9.75a6.75 6.75 0 0 1 13.5 0z" />
      <circle cx="9" cy="7.5" r="2.25" />
    </>
  ),
  insights: (
    <>
      <path d="M2.2 15.8h13.6" />
      <path d="M13.5 15V7.5M9 15V3M4.5 15v-4.5" />
    </>
  ),
  health: <path d="M16.5 9h-3l-2.25 6.75L6.75 2.25 4.5 9H1.5" />,
  /* Magnifier scaled from NeighborhoodTable's 24-grid glyph. */
  search: (
    <>
      <circle cx="8.25" cy="8.25" r="5.25" />
      <path d="M12.38 12.38 15.75 15.75" />
    </>
  ),
  close: (
    <>
      <path d="M4.5 4.5l9 9" />
      <path d="M13.5 4.5l-9 9" />
    </>
  ),
  'chevron-down': <path d="M4.5 6.75 9 11.25l4.5-4.5" />,
  'chevron-up': <path d="M4.5 11.25 9 6.75l4.5 4.5" />,
  'chevron-left': <path d="M11.25 4.5 6.75 9l4.5 4.5" />,
  'chevron-right': <path d="M6.75 4.5 11.25 9l-4.5 4.5" />,
  external: (
    <>
      <path d="M13.5 9.75v4.5a1.5 1.5 0 0 1-1.5 1.5H4.5A1.5 1.5 0 0 1 3 14.25V6a1.5 1.5 0 0 1 1.5-1.5h4.5" />
      <path d="M11.25 2.25h4.5v4.5" />
      <path d="M15.38 2.63 8.25 9.75" />
    </>
  ),
  /* The banner/triangle alert glyph (Layout.jsx BannerIcon), redrawn on the
     18 grid. */
  warning: (
    <>
      <path d="M7.72 2.89 1.36 13.5a1.5 1.5 0 0 0 1.28 2.25h12.72a1.5 1.5 0 0 0 1.28-2.25L10.28 2.89a1.5 1.5 0 0 0-2.56 0z" />
      <path d="M9 6.75v3" />
      <path d="M9 12.75h.01" />
    </>
  ),
  /* Toast status glyphs on the shared grid. */
  check: <path d="M6.2 9.2l2 2 3.8-4.5" />,
  info: (
    <>
      <circle cx="9" cy="9" r="6.75" />
      <path d="M9 8.25v4.5" />
      <path d="M9 5.25v.2" />
    </>
  ),
  error: (
    <>
      <circle cx="9" cy="9" r="6.75" />
      <path d="M9 5.25v4.5" />
      <path d="M9 12.75v.2" />
    </>
  ),
}

export default function Icon({ name, size = 18, strokeWidth = 1.5, className, ...rest }) {
  const paths = PATHS[name]
  if (!paths) return null
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...rest}
    >
      {paths}
    </svg>
  )
}
