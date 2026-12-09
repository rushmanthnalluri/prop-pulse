/**
 * App shell (blueprint §3/§4): 264px sticky sidebar — brand, the grouped nav
 * (PRODUCT pages first, then the WORKBENCH 9-stage pipeline stepper
 * deep-linking into /workflow/*) with inline-SVG icons, and a footer holding
 * the active dataset, the API service-status card and the desktop collapse
 * toggle. Collapsed rail mode (≥901px, persisted to localStorage) clips every
 * label instead of display:none, so accessible names survive the icon rail;
 * links carry native `title` tooltips while collapsed. The content column
 * opens with a context header — current page title (mirroring the
 * "{Page} · PropPulse" document.title convention), the API-status chip and
 * one quick action — above the centered 940px container and the mono footer.
 *
 * ≤900px the sidebar gives way to a top bar inside the header (hamburger +
 * brand + compact API chip); the same <aside> restyles into a slide-in
 * drawer that is display:none while closed, so the off-canvas panel never
 * pollutes the tab order or the horizontal-overflow audit. Esc, the backdrop
 * or the drawer's close button dismiss it and return focus to the hamburger;
 * route changes close it silently (focus-on-route-change owns focus then) and
 * body scroll locks while it is open.
 *
 * The sidebar footer's dataset fact resolves the active id from the
 * ?dataset= URL param first (workflow routes), then the localStorage mirror,
 * then the bundled default — the same precedence WorkflowShell applies — and
 * names ds_ upload ids through the workflow datasets list, with a humanized
 * fallback when the API is unreachable. It no longer lags a dataset switch
 * or leaks the raw upload id.
 *
 * The API-status poll pauses when the tab is hidden and re-checks on
 * visibility return or manual click; window online/offline events update the
 * pill promptly between polls. Down/degraded states raise the alert-language
 * banners above the main column. Shell presentation beyond the styles.css
 * base lives in ../styles/shell.css, scoped to .shell-* classes.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, Outlet, useLocation, useMatch } from 'react-router'
import { api } from '../api/client'
import { listDatasets } from '../api/workflow'
import { useLocalStorage } from '../hooks/useLocalStorage'
import {
  DATASET_ID_RE,
  WORKFLOW_STAGES,
  WORKFLOW_STORAGE_KEY,
  stageBySlug,
} from '../pages/workflow/stages'
import '../styles/shell.css'

/* The sidebar stepper carries the nine real pipeline stages (01–09); stages
   10–12 are bridge stages into the champion product pages, which the Product
   group already covers. StagePager chains the full 12-stage order. */
const PIPELINE_STAGES = WORKFLOW_STAGES.slice(0, 9)

/* Inline-SVG nav icons — 18px, currentColor, 1.5 stroke, round caps. */
const NAV_ICON = {
  width: 18,
  height: 18,
  viewBox: '0 0 18 18',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
  focusable: 'false',
}
const IconOverview = () => (
  <svg {...NAV_ICON}>
    <rect x="2.5" y="2.5" width="5.5" height="5.5" rx="1" />
    <rect x="10" y="2.5" width="5.5" height="5.5" rx="1" />
    <rect x="2.5" y="10" width="5.5" height="5.5" rx="1" />
    <rect x="10" y="10" width="5.5" height="5.5" rx="1" />
  </svg>
)
const IconValuation = () => (
  <svg {...NAV_ICON}>
    <path d="M15.44 10.06l-5.38 5.38a1.5 1.5 0 0 1-2.12 0L1.5 9V1.5H9l6.44 6.44a1.5 1.5 0 0 1 0 2.12z" />
    <circle cx="5.25" cy="5.25" r="0.9" />
  </svg>
)
const IconMarket = () => (
  <svg {...NAV_ICON}>
    <path d="M15.75 7.5c0 5.25-6.75 9.75-6.75 9.75s-6.75-4.5-6.75-9.75a6.75 6.75 0 0 1 13.5 0z" />
    <circle cx="9" cy="7.5" r="2.25" />
  </svg>
)
const IconInsights = () => (
  <svg {...NAV_ICON}>
    <path d="M2.2 15.8h13.6" />
    <path d="M13.5 15V7.5M9 15V3M4.5 15v-4.5" />
  </svg>
)
const IconHealth = () => (
  <svg {...NAV_ICON}>
    <path d="M16.5 9h-3l-2.25 6.75L6.75 2.25 4.5 9H1.5" />
  </svg>
)

const PRODUCT_ITEMS = [
  { to: '/', label: 'Overview', end: true, Icon: IconOverview },
  { to: '/valuation', label: 'Valuation', Icon: IconValuation },
  { to: '/market', label: 'Market Intelligence', Icon: IconMarket },
  { to: '/model', label: 'Model Insights', Icon: IconInsights },
  { to: '/health', label: 'Model Health', Icon: IconHealth },
]

const TITLES = {
  '/': 'Overview · PropPulse',
  '/valuation': 'Valuation · PropPulse',
  '/market': 'Market Intelligence · PropPulse',
  '/model': 'Model Insights · PropPulse',
  '/health': 'Model Health · PropPulse',
}

/** "{Stage title} · PropPulse" for any /workflow/* path, null elsewhere. */
function workflowDocumentTitle(pathname) {
  if (!pathname.startsWith('/workflow')) return null
  const match = pathname.match(/^\/workflow\/([^/?#]+)/)
  const stage = match ? stageBySlug(match[1]) : null
  return stage ? `${stage.title} · PropPulse` : 'ML Workbench · PropPulse'
}

/* WORKFLOW_STORAGE_KEY comes from pages/workflow/stages (the shell mirrors
   the active dataset there; the sidebar only reads it) — imported from that
   dependency-free module so the lazy workflow pages stay out of this bundle. */

/** Shell-owned persistence: the desktop sidebar collapse preference. */
const SHELL_STORAGE_KEY = 'proppulse:shell'

/**
 * One sidebar item: `li.is-active > a > [step-num|icon] + step-label`, exactly
 * the reference stepper DOM. `useMatch` drives the active state so the <li>
 * can carry `is-active` (blueprint §4 selector) and the link `aria-current`.
 * Icons are aria-hidden decoration; the accessible name stays the label. In
 * the collapsed rail a native `title` tooltip stands in for the clipped
 * label (content still wins the accessible-name computation, so e2e
 * getByRole name queries are unaffected).
 */
function SidebarItem({ to, num, label, end = false, dataStage, Icon = null, collapsed = false }) {
  const match = useMatch({ path: to, end })
  return (
    <li className={match ? 'is-active' : undefined}>
      <Link
        to={to}
        aria-current={match ? 'page' : undefined}
        data-stage={dataStage}
        title={collapsed ? label : undefined}
      >
        {num && <span className="step-num">{num}</span>}
        {Icon && (
          <span className="shell-nav-icon" aria-hidden="true">
            <Icon />
          </span>
        )}
        <span className="step-label">{label}</span>
      </Link>
    </li>
  )
}

function useApiStatus() {
  const [status, setStatus] = useState('checking') // checking | up | degraded | down
  const [checkedAt, setCheckedAt] = useState(null)
  const timer = useRef(null)

  const check = useCallback(async () => {
    try {
      const data = await api.health()
      const loaded = data?.models_loaded ?? {}
      const degraded = Object.values(loaded).some((v) => v === false)
      setStatus(degraded ? 'degraded' : 'up')
    } catch {
      setStatus('down')
    }
    setCheckedAt(new Date())
  }, [])

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') check()
    }
    tick()
    timer.current = setInterval(tick, 30_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer.current)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [check])

  // React to connectivity events promptly instead of waiting up to 30s for
  // the next poll: offline marks the API down immediately, online re-checks.
  useEffect(() => {
    const onOffline = () => setStatus('down')
    const onOnline = () => check()
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }, [check])

  return { status, checkedAt, recheck: check }
}

const STATUS_LABEL = {
  checking: 'Checking API…',
  up: 'API connected',
  degraded: 'API degraded',
  down: 'API offline',
}

/** Short visible word for the ≤900px chip (the full label stays the
    aria-label) — a colour-only dot is never the sole status signal. */
const STATUS_SHORT = {
  checking: 'Checking',
  up: 'Connected',
  degraded: 'Degraded',
  down: 'Offline',
}

/** "Checked 16:47:03" meta under the status pill (24h, tabular). */
function checkedMeta(checkedAt) {
  if (!checkedAt) return 'Awaiting first check'
  const pad = (n) => String(n).padStart(2, '0')
  return `Checked ${pad(checkedAt.getHours())}:${pad(checkedAt.getMinutes())}:${pad(
    checkedAt.getSeconds(),
  )}`
}

function ApiStatus({ status, onRecheck }) {
  return (
    <button
      type="button"
      className={`api-status api-status--${status} shell-status-pill`}
      onClick={onRecheck}
      title={`${STATUS_LABEL[status]} — click to re-check`}
      aria-live="polite"
    >
      <span className="api-status-dot" aria-hidden="true" />
      <span className="shell-status-label">{STATUS_LABEL[status]}</span>
      <svg
        className="shell-status-recheck"
        width="13"
        height="13"
        viewBox="0 0 14 14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M13.4 2.3v3.5H9.9" />
        <path d="M11.95 8.75a5.25 5.25 0 1 1-1.24-5.46L13.4 5.83" />
      </svg>
    </button>
  )
}

/** Non-interactive status twin for the ≤900px top bar: the visible short
    word means the dot is never colour-only (full label is the aria-label). */
function ApiStatusCompact({ status }) {
  return (
    <span
      className={`api-status-compact api-status-compact--${status}`}
      role="status"
      aria-label={STATUS_LABEL[status]}
    >
      <span className="api-status-dot" aria-hidden="true" />
      <span aria-hidden="true">{STATUS_SHORT[status]}</span>
    </span>
  )
}

/** Gold pulse mark — the one branded gradient in the system (styles.css). */
function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg
        width="15"
        height="15"
        viewBox="0 0 15 15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M1.8 8.2h2.3l1.6-4 2.6 8 1.7-4h3.3" />
      </svg>
    </span>
  )
}

/** Hamburger glyph for the ≤900px menu button. */
function MenuIcon() {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 17 17"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2.5 4.5h12" />
      <path d="M2.5 8.5h12" />
      <path d="M2.5 12.5h12" />
    </svg>
  )
}

/** Close (×) glyph for the open drawer. */
function CloseIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 15 15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3.5 3.5l8 8" />
      <path d="M11.5 3.5l-8 8" />
    </svg>
  )
}

/** Alert glyph for the API banners (severity colour comes from the banner). */
function BannerIcon() {
  return (
    <svg
      className="shell-banner-icon"
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6.86 2.57 1.21 12a1.33 1.33 0 0 0 1.14 2h11.3a1.33 1.33 0 0 0 1.14-2L9.14 2.57a1.33 1.33 0 0 0-2.28 0z" />
      <path d="M8 6v2.67" />
      <path d="M8 11.33h.01" />
    </svg>
  )
}

/**
 * Active-dataset resolution for the sidebar footer: the ?dataset= URL param
 * wins on workflow routes, then the localStorage mirror, then the bundled
 * default (the same precedence WorkflowShell applies). ds_ upload ids are
 * named through the workflow datasets list; the fetch is memoized per id so
 * an unknown or unreachable record never refetch-loops, and the label falls
 * back to a humanized form of the id when the API can't answer.
 */
function useActiveDataset() {
  const location = useLocation()
  const [storedWorkflow] = useLocalStorage(WORKFLOW_STORAGE_KEY, null)
  const [datasets, setDatasets] = useState(null)
  const lastFetchRef = useRef(null)

  const paramId = location.pathname.startsWith('/workflow')
    ? new URLSearchParams(location.search).get('dataset')
    : null
  const storedId = typeof storedWorkflow?.dataset_id === 'string' ? storedWorkflow.dataset_id : null
  const datasetId =
    paramId && DATASET_ID_RE.test(paramId)
      ? paramId
      : storedId && DATASET_ID_RE.test(storedId)
        ? storedId
        : 'ames'

  useEffect(() => {
    if (datasets?.some((record) => record?.dataset_id === datasetId)) return undefined
    if (lastFetchRef.current === datasetId) return undefined
    lastFetchRef.current = datasetId
    let cancelled = false
    const controller = new AbortController()
    listDatasets(controller.signal)
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setDatasets(list)
      })
      .catch(() => {
        /* API unreachable — the humanized fallback label below covers it. */
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [datasetId, datasets])

  const record = datasets?.find((entry) => entry?.dataset_id === datasetId) ?? null
  const label =
    record?.name ??
    (datasetId === 'ames' ? 'Ames Housing (bundled)' : `Uploaded dataset (${datasetId})`)
  return { datasetId, label }
}

export default function Layout() {
  const { status, checkedAt, recheck } = useApiStatus()
  const location = useLocation()
  const sidebarRef = useRef(null)
  const mainRef = useRef(null)
  const prevPathRef = useRef(location.pathname)
  const { datasetId: activeDatasetId, label: activeDatasetLabel } = useActiveDataset()

  const [storedShell, setStoredShell] = useLocalStorage(SHELL_STORAGE_KEY, null)
  const sidebarCollapsed = storedShell?.collapsed === true
  const toggleSidebar = useCallback(() => {
    setStoredShell((prev) => ({
      ...(prev && typeof prev === 'object' ? prev : {}),
      collapsed: !(prev?.collapsed === true),
    }))
  }, [setStoredShell])

  /* --- ≤900px drawer state ------------------------------------------------ */
  const [drawerOpen, setDrawerOpen] = useState(false)
  const menuButtonRef = useRef(null)
  const drawerCloseRef = useRef(null)
  const returnFocusRef = useRef(false)

  const closeDrawer = useCallback((returnFocus = true) => {
    returnFocusRef.current = returnFocus
    setDrawerOpen(false)
  }, [])

  // Focus management: opening moves focus into the drawer (its close
  // button); a manual close returns focus to the hamburger. Route-change
  // closes stay silent — the focus-on-route-change effect owns focus then.
  useEffect(() => {
    if (drawerOpen) {
      drawerCloseRef.current?.focus()
    } else if (returnFocusRef.current) {
      returnFocusRef.current = false
      menuButtonRef.current?.focus()
    }
  }, [drawerOpen])

  // Esc dismisses the drawer.
  useEffect(() => {
    if (!drawerOpen) return undefined
    const onKeyDown = (event) => {
      if (event.key === 'Escape') closeDrawer(true)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [drawerOpen, closeDrawer])

  // Body scroll stays locked while the drawer overlays the page.
  useEffect(() => {
    if (!drawerOpen) return undefined
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [drawerOpen])

  // Leaving the ≤900px range always settles the drawer closed.
  useEffect(() => {
    const media = window.matchMedia('(min-width: 901px)')
    const onChange = () => {
      if (media.matches) closeDrawer(false)
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [closeDrawer])

  // Any navigation closes the drawer.
  useEffect(() => {
    setDrawerOpen(false)
  }, [location.pathname])

  // Clicking any sidebar link closes the drawer; re-selecting the already
  // active page navigates nowhere, so focus returns to the hamburger.
  const onSidebarClick = useCallback(
    (event) => {
      const link = event.target.closest('a')
      if (!link) return
      closeDrawer(link.getAttribute('aria-current') === 'page')
    },
    [closeDrawer],
  )

  const documentTitle =
    TITLES[location.pathname] ??
    workflowDocumentTitle(location.pathname) ??
    '404 · PropPulse'

  useEffect(() => {
    document.title = documentTitle
  }, [documentTitle])

  // Header page context — mirrors the "{Page} · PropPulse" title convention.
  const pageTitle =
    documentTitle === '404 · PropPulse'
      ? 'Page not found'
      : documentTitle.replace(/ · PropPulse$/, '')
  const pageKicker = location.pathname.startsWith('/workflow') ? 'ML Workbench' : null

  // Keep the active stepper item visible inside the ≤900px drawer (the
  // .shell-navwrap wrapper is the scroller there; on desktop neither wrapper
  // scrolls and the assignment is a no-op). Manual scrollLeft, NOT
  // scrollIntoView: scrollIntoView also moves Chromium's sequential-focus
  // start point to the active link, so the first Tab after navigation would
  // skip the skip-link and every nav item before the active one (hardening
  // §21 keyboard-walk regression).
  useEffect(() => {
    const active = sidebarRef.current?.querySelector('.pipeline-stepper li.is-active a')
    const strip = active?.closest('.shell-navwrap') ?? active?.closest('.pipeline-stepper')
    if (!active || !strip) return
    const delta = active.getBoundingClientRect().left - strip.getBoundingClientRect().left
    strip.scrollLeft += delta - (strip.clientWidth - active.clientWidth) / 2
  }, [location.pathname])

  // Focus-on-route-change (UI UX Pro Max `focus-on-route-change` rule): move
  // focus to the <main> region after navigation so screen-reader users start
  // at the new content instead of the old page position. Skipped on first
  // render (don't steal focus from a restored browser session) — guarded by
  // path comparison, not a boolean flag, because StrictMode replays mount
  // effects in dev and a flag would already be consumed by the replay.
  useEffect(() => {
    if (prevPathRef.current === location.pathname) return
    prevPathRef.current = location.pathname
    mainRef.current?.focus({ preventScroll: true })
  }, [location.pathname])

  return (
    <div
      className={`app-shell shell-root${sidebarCollapsed ? ' shell-root--collapsed' : ''}${
        drawerOpen ? ' shell-root--nav-open' : ''
      }`}
    >
      <a className="skip-link" href="#main">Skip to content</a>

      <aside
        className="pipeline-sidebar"
        id="shell-drawer"
        ref={sidebarRef}
        onClick={onSidebarClick}
      >
        <div className="shell-brandrow">
          <Link className="sidebar-brand" to="/">
            <BrandMark />
            <span className="brand-text">
              <span className="brand-line-1">PropPulse</span>
              <span className="brand-line-2">Property Intelligence</span>
            </span>
          </Link>

          {/* Drawer close — CSS shows it only inside the ≤900px drawer. */}
          <button
            type="button"
            className="shell-drawer-close"
            aria-label="Close navigation menu"
            onClick={() => closeDrawer(true)}
            ref={drawerCloseRef}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="shell-navwrap">
          <p className="nav-caption shell-caption">Product</p>
          <nav
            className="pipeline-stepper pipeline-stepper--product shell-nav shell-nav--product"
            aria-label="Product pages"
          >
            <ol>
              {PRODUCT_ITEMS.map((item) => (
                <SidebarItem
                  key={item.to}
                  to={item.to}
                  label={item.label}
                  end={item.end}
                  Icon={item.Icon}
                  collapsed={sidebarCollapsed}
                />
              ))}
            </ol>
          </nav>

          <p className="nav-caption shell-caption">Workbench</p>
          <nav className="pipeline-stepper shell-nav" aria-label="ML pipeline stages">
            <ol>
              {PIPELINE_STAGES.map((stage) => (
                <SidebarItem
                  key={stage.slug}
                  to={`/workflow/${stage.slug}`}
                  num={stage.num}
                  label={stage.title}
                  dataStage={stage.slug}
                  collapsed={sidebarCollapsed}
                />
              ))}
            </ol>
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="shell-foot-fact">
            <span className="shell-foot-caption">Dataset</span>
            <span className="sidebar-dataset" title={activeDatasetId}>
              {activeDatasetLabel}
            </span>
          </div>
          <div className="shell-status-card">
            <ApiStatus status={status} onRecheck={recheck} />
            <span className="shell-status-meta">{checkedMeta(checkedAt)}</span>
          </div>
        </div>

        <button
          type="button"
          className="shell-collapse"
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={toggleSidebar}
        >
          <svg
            className="shell-collapse-icon"
            width="15"
            height="15"
            viewBox="0 0 15 15"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M8.6 3.2 5 7.5l3.6 4.3" />
            <path d="M12.4 3.2 8.8 7.5l3.6 4.3" />
          </svg>
          <span className="shell-collapse-label">Collapse</span>
        </button>
      </aside>

      {/* Scrim behind the open ≤900px drawer (alpha-only black, not a theme
          colour); keyboard dismissal rides Esc / the drawer's close button. */}
      {drawerOpen && (
        <div className="shell-backdrop" aria-hidden="true" onClick={() => closeDrawer(true)} />
      )}

      <div className="app-body">
        <header className="shell-header">
          {/* ≤900px top-bar cluster: menu button + brand + compact chip (CSS
              hides the button and brand on desktop). */}
          <button
            type="button"
            className="shell-menu-btn"
            aria-expanded={drawerOpen}
            aria-controls="shell-drawer"
            aria-label={drawerOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() => (drawerOpen ? closeDrawer(true) : setDrawerOpen(true))}
            ref={menuButtonRef}
          >
            <MenuIcon />
          </button>

          <Link className="sidebar-brand shell-header-brand" to="/">
            <BrandMark />
            <span className="brand-text">
              <span className="brand-line-1">PropPulse</span>
            </span>
          </Link>

          <p className="shell-page-context">
            {pageKicker && <span className="shell-page-kicker">{pageKicker}</span>}
            <span className="shell-page-title">{pageTitle}</span>
          </p>

          <div className="shell-header-actions">
            <ApiStatus status={status} onRecheck={recheck} />
            <ApiStatusCompact status={status} />
            {location.pathname !== '/valuation' && (
              <Link className="btn btn-sm btn-primary shell-quick" to="/valuation">
                <IconValuation />
                Estimate value
              </Link>
            )}
          </div>
        </header>

        {status === 'down' && (
          <div className="error-banner" role="alert">
            <span className="shell-banner-msg">
              <BannerIcon />
              <span>
                <strong>API offline.</strong> Valuations and market data are
                unavailable until the backend responds.
              </span>
            </span>
            <button type="button" className="btn btn-sm btn-secondary" onClick={recheck}>
              Retry connection
            </button>
          </div>
        )}
        {status === 'degraded' && (
          <div className="error-banner error-banner--warn" role="alert">
            <span className="shell-banner-msg">
              <BannerIcon />
              <span>
                <strong>API degraded.</strong> One or more models are not loaded;
                some features may be unavailable.
              </span>
            </span>
            <button type="button" className="btn btn-sm btn-secondary" onClick={recheck}>
              Re-check
            </button>
          </div>
        )}

        <main id="main" tabIndex={-1} ref={mainRef}>
          <Outlet />
        </main>

        <footer className="site-footer">
          <div className="footer-row">
            <span>PropPulse · property intelligence for Ames, IA</span>
            <span>9-stage ML workflow</span>
          </div>
        </footer>
      </div>
    </div>
  )
}
