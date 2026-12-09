/**
 * Valuation page (SPEC §5.2 — the product; blueprint §8.10 predict): the
 * structured property form left, the sticky result aside right in the
 * reference's result hierarchy — verdict price → ~80% range → sale
 * probability → facts → explanation, then supporting panels (why this value
 * → micro-market → price position → comparable sales → what-if scenarios →
 * provenance). GET /model/info is fetched once for the page-meta line and
 * the panel's coverage/R²/MAE figures — additive only: when it fails, those
 * figures are omitted, never hardcoded.
 *
 * Layout mirrors the reference `.predict-grid` (1.25fr/0.75fr, gap 36px,
 * collapses ≤820px — styles.css) with the estimate result panel stuck at top
 * 24px (the filled rail is too tall for an aside-level sticky to engage) and
 * `aria-live=polite`. The form column tail-sticks on desktop (2.0): the
 * measured --form-stick-top pins its bottom edge to the viewport bottom once
 * the form is taller than the viewport, so long result rails no longer leave
 * a void under the form. Submit errors surface above the grid (reference
 * position) with a retry; field-level 422s map into the form itself.
 *
 * Submit pipeline (AUDIT §6.12 — all four behaviors kept): abort-supersede
 * on a new run, previous result kept dimmed while reloading, smooth
 * scroll-into-view on ≤820px honoring reduced motion, and the scenario
 * explorer remounts keyed by the payload. The error path is fixed
 * (AUDIT §2.2): a failed re-submit keeps the previous result dimmed with an
 * inline banner + toast — `result: null` only happens on Reset.
 *
 * State sharing (SPEC §5.2.2/§7.7): the submitted payload is mirrored to the
 * URL (shareable links; the ?neighborhood= handshake is one case of it) and
 * persisted to localStorage (proppulse:last-valuation); on load, URL params
 * win, else a "Restore last valuation" chip offers the stored payload.
 * Client-only — no backend exists for saved work (CONTRACT §5.15).
 *
 * Rail actions (result on screen): "Copy share link" serializes the FULL
 * current form state (live values mirrored up from PropertyForm) into the
 * URL and copies it with toast feedback; "Print / save as PDF" calls
 * window.print() — styles/print.css swaps the app for PrintReport, a
 * print-only document whose honesty footnotes (simulated target, training
 * window) always survive.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { api } from '../api/client'
import { useApi } from '../api/useApi'
import { useLocalStorage } from '../hooks/useLocalStorage'
import { LAST_VALUATION_KEY } from '../constants'
import { formatDateTime, formatMetric, formatPct } from '../format'
import { useToast } from '../components/Toast'
import BusyButton from '../components/shared/BusyButton'
import useReducedMotion from '../components/shared/useReducedMotion'
import { PanelSkeleton } from '../components/StateView'
import PropertyForm from '../components/shared/PropertyForm'
import ResultHero from '../components/valuation/ResultHero'
import PinnedComparison from '../components/valuation/PinnedComparison'
import MicroMarketCard from '../components/valuation/MicroMarketCard'
import {
  FORM_DEFAULTS,
  parseUrlValues,
  payloadSummary,
  payloadToFormValues,
  payloadToParams,
} from '../components/valuation/formConfig'
import FactorBars from '../components/FactorBars'
import MarketPosition from '../components/MarketPosition'
import CompsTable from '../components/CompsTable'
import ScenarioExplorer from '../components/ScenarioExplorer'
import PrintReport from '../components/valuation/PrintReport'
import { copyText, formValuesToShareParams, shareUrlFromParams } from '../components/valuation/shareLink'
import '../styles/valuation.css'
import '../styles/print.css'

export default function ValuationPage() {
  const [state, setState] = useState({ result: null, loading: false, error: null })
  const [submittedPayload, setSubmittedPayload] = useState(null)
  // The payload that produced the kept result — updated only on success, so a
  // failed re-submit (which keeps the previous result dimmed, AUDIT §2.2)
  // never pairs the old estimate with comps/scenarios for the new payload.
  const [resultPayload, setResultPayload] = useState(null)
  const [resultAt, setResultAt] = useState(null)
  const [seed, setSeed] = useState(null)
  const [restoreDismissed, setRestoreDismissed] = useState(false)
  const [lastPayload, setLastPayload] = useLocalStorage(LAST_VALUATION_KEY, null)
  // Comps response lifted from CompsTable for the print report (no 2nd POST).
  const [compsData, setCompsData] = useState(null)
  const abortRef = useRef(null)
  const hadResultRef = useRef(false)
  const railRef = useRef(null)
  const gridRef = useRef(null)
  // Live form values, mirrored up from PropertyForm for the share link.
  const formValuesRef = useRef(FORM_DEFAULTS)
  const trackFormValues = useCallback((values) => {
    formValuesRef.current = values
  }, [])
  const toast = useToast()
  const reducedMotion = useReducedMotion()
  const [searchParams, setSearchParams] = useSearchParams()

  // Validated URL-param form values (bad values dropped silently, SPEC §7.7).
  // Identity changes only when the search params change — the form merges
  // them, which also keeps the ?neighborhood= handshake re-applying.
  const prefill = useMemo(() => parseUrlValues(searchParams), [searchParams])

  // Page-meta line + the panel's coverage/R²/MAE figures (SPEC §5.2: fetched
  // once, additive — omitted when unavailable, never hardcoded).
  const fetchModelInfo = useCallback((signal) => api.modelInfo(signal), [])
  const { data: modelInfo } = useApi(fetchModelInfo)
  // mae/r2 pass through raw — ResultHero and ConfidenceNote re-wrap and re-guard.
  const testMae = modelInfo?.regression?.test_metrics?.mae
  const intervalCoverage = Number(modelInfo?.regression?.test_metrics?.interval_coverage)
  const testR2 = modelInfo?.regression?.test_metrics?.r2

  const metaParts = useMemo(() => {
    if (!modelInfo) return []
    const parts = []
    const champion = [modelInfo.regression?.name, modelInfo.regression?.version]
      .filter(Boolean)
      .join('_')
    if (champion) parts.push(`Champion ${champion}`)
    const rmsle = Number(modelInfo.regression?.test_metrics?.rmsle)
    if (Number.isFinite(rmsle)) parts.push(`test RMSLE ${formatMetric(rmsle, 4)}`)
    if (Number.isFinite(intervalCoverage)) {
      parts.push(`range coverage ${formatPct(intervalCoverage)}`)
    }
    const threshold = Number(modelInfo.classification?.threshold)
    if (Number.isFinite(threshold)) parts.push(`threshold ${formatPct(threshold)}`)
    return parts
  }, [modelInfo, intervalCoverage])

  // AUD-10: abort the in-flight /predict if the page unmounts mid-request.
  useEffect(() => () => abortRef.current?.abort(), [])

  // Tail-stick offset for the form column (2.0: the filled rail runs ~3200px
  // while the form ends near ~1100px, leaving a ~1000px void beneath it).
  // Pure CSS can't pin an element by its own bottom edge (sticky insets
  // resolve against the containing block), so the offset is measured here
  // and set inline as --form-stick-top; valuation.css consumes it ≥821px.
  // A form that fits the viewport gets a plain top-stick (24px); an over-
  // tall form pins the moment its bottom edge reaches the viewport bottom,
  // keeping the last fieldset + submit row in view while the rail scrolls.
  useEffect(() => {
    const form = gridRef.current?.querySelector('form.valuation-form')
    if (!form || typeof ResizeObserver === 'undefined') return undefined
    const EDGE = 24 // matches --space-5, the estimate panel's sticky top
    const update = () => {
      const top = Math.min(EDGE, window.innerHeight - form.offsetHeight - EDGE)
      form.style.setProperty('--form-stick-top', `${Math.round(top)}px`)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(form)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      form.style.removeProperty('--form-stick-top')
    }
  }, [])

  const submit = (payload) => {
    abortRef.current?.abort() // supersede any in-flight run
    const controller = new AbortController()
    abortRef.current = controller
    hadResultRef.current = Boolean(state.result)
    setSubmittedPayload(payload)
    setLastPayload(payload) // persist for the restore chip
    setSearchParams(payloadToParams(payload), { replace: true }) // shareable URL
    // Keep the previous result on screen (dimmed) while reloading.
    setState((prev) => ({ result: prev.result, loading: true, error: null }))
    api
      .predict(payload, controller.signal)
      .then((result) => {
        setState({ result, loading: false, error: null })
        setResultPayload(payload)
        setResultAt(new Date())
        toast.success(hadResultRef.current ? 'Estimate updated' : 'Estimate ready')
        // Single-column layouts: bring the result rail into view after success.
        if (window.matchMedia('(max-width: 820px)').matches) {
          railRef.current?.scrollIntoView({
            behavior: reducedMotion ? 'auto' : 'smooth',
            block: 'start',
          })
        }
      })
      .catch((error) => {
        if (error?.name === 'AbortError') return // unmounted or superseded
        // FIX (AUDIT §2.2): a failed re-submit keeps the previous result.
        setState((prev) => ({ result: prev.result, loading: false, error }))
        toast.error(
          hadResultRef.current ? 'Estimate failed — previous result kept' : 'Estimate failed',
          error?.status === 422
            ? 'Fix the highlighted fields and try again.'
            : error?.message || undefined,
        )
      })
  }

  const loadExample = () => setSeed({ values: { ...FORM_DEFAULTS } })

  // "Copy share link": serialize the FULL current form state (live values,
  // not the last submitted payload) into the URL, then copy it — the toast
  // confirms, or points at the address bar when the clipboard is unavailable.
  const copyShareLink = async () => {
    const params = formValuesToShareParams(formValuesRef.current)
    setSearchParams(params, { replace: true })
    const copied = await copyText(shareUrlFromParams(params))
    if (copied) {
      toast.success('Share link copied', 'The link encodes the full form state.')
    } else {
      toast.error(
        "Couldn't copy automatically",
        'The address bar holds the same link — copy it there.',
      )
    }
  }

  const handleReset = () => {
    abortRef.current?.abort()
    setSeed({ values: { ...FORM_DEFAULTS } })
    // result: null only on Reset (SPEC §5.2.2).
    setState({ result: null, loading: false, error: null })
    setSubmittedPayload(null)
    setResultPayload(null)
    setResultAt(null)
    setCompsData(null)
    setSearchParams(new URLSearchParams(), { replace: true })
  }

  // "Restore last valuation" — only when the URL carries no valuation state.
  const restoreSummary = useMemo(() => payloadSummary(lastPayload), [lastPayload])
  const showRestore = !prefill && restoreSummary !== null && !restoreDismissed
  const restoreLast = () => {
    setSeed({ values: payloadToFormValues(lastPayload) })
    setRestoreDismissed(true)
  }

  const { result } = state
  const versions = result?.model_version
  const provenanceParts = []
  if (versions?.regression && versions?.classification) {
    provenanceParts.push(`${versions.regression} + ${versions.classification}`)
  } else if (versions?.regression) {
    provenanceParts.push(versions.regression)
  }
  if (versions?.feature_version) provenanceParts.push(`features ${versions.feature_version}`)
  if (modelInfo?.dataset_version) provenanceParts.push(modelInfo.dataset_version)
  if (resultAt) provenanceParts.push(`estimated ${formatDateTime(resultAt.toISOString())}`)

  return (
    <>
      <header className="page-head">
        <span className="kicker">Valuation</span>
        <h1 className="page-title">Value a property</h1>
        <p className="page-desc">
          Estimate a home&apos;s market value in Ames, IA — with an ~80% range, a calibrated
          30-day sale probability, micro-market context, and comparable sales. Trained on
          2006–2008 historical sales.
        </p>
        {metaParts.length > 0 && <p className="page-meta">{metaParts.join(' · ')}</p>}
      </header>

      {showRestore && (
        <div className="restore-bar">
          <span className="restore-text">
            A previous valuation is saved on this device
            <span className="restore-summary"> · {restoreSummary}</span>
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={restoreLast}>
            Restore last valuation
          </button>
          <button
            type="button"
            className="restore-dismiss"
            aria-label="Dismiss"
            onClick={() => setRestoreDismissed(true)}
          >
            ×
          </button>
        </div>
      )}

      {state.error && (
        <div className="alert alert-error mb-24" role="alert">
          <span className="alert-title">Valuation failed</span>
          {state.error?.status === 422
            ? 'Check the highlighted inputs — the API rejected some fields.'
            : state.error?.message || 'An unexpected error occurred.'}
          {result && (
            <span className="rail-error-note">
              The previous estimate is kept below, dimmed.
            </span>
          )}
          <div className="alert-actions">
            <BusyButton
              busy={state.loading}
              busyLabel="Retrying…"
              className="btn btn-secondary btn-sm"
              onClick={() => submittedPayload && submit(submittedPayload)}
            >
              Try again
            </BusyButton>
          </div>
        </div>
      )}

      <div className="predict-grid valuation-grid" ref={gridRef}>
        <PropertyForm
          onSubmit={submit}
          onReset={handleReset}
          onLoadExample={loadExample}
          submitting={state.loading}
          serverError={state.error}
          seed={seed}
          prefill={prefill}
          onValuesChange={trackFormValues}
        />

        <aside className="predict-result valuation-rail" ref={railRef} aria-live="polite">
          {state.loading && !result && (
            <>
              <PanelSkeleton height={190} />
              <PanelSkeleton height={110} />
              <PanelSkeleton height={180} />
            </>
          )}

          {!state.loading && !result && (
            <div className="result-panel">
              <svg
                className="rail-empty-icon"
                width="26"
                height="26"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3.5 3.5h7.3l9.7 9.7-7.3 7.3-9.7-9.7V3.5z" />
                <circle cx="8.2" cy="8.2" r="1.4" />
              </svg>
              <span className="result-kicker">Awaiting input</span>
              <span className="result-verdict result-verdict-idle" aria-hidden="true">
                —
              </span>
              <p className="note note-flush">
                Submit the form to see the estimate, its ~80% range, sale likelihood, and
                comparable sales — or load the example property to try the champion model.
              </p>
              <div className="rail-empty-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={loadExample}
                >
                  Load example property
                </button>
              </div>
            </div>
          )}

          {result && (
            <div
              className={`rail-stack${state.loading || state.error ? ' dim-stale' : ''}`}
              aria-busy={state.loading}
            >
              <div className="rail-actions">
                <BusyButton
                  className="btn btn-secondary btn-sm"
                  busyLabel="Copying…"
                  onClick={copyShareLink}
                >
                  Copy share link
                </BusyButton>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => window.print()}
                  title="Open the browser print dialog — choose “Save as PDF” there"
                >
                  Print / save as PDF
                </button>
              </div>
              <ResultHero result={result} coverage={intervalCoverage} mae={testMae} r2={testR2} />
              <PinnedComparison result={result} payload={resultPayload} />
              <FactorBars factors={result.top_price_factors} />
              <MicroMarketCard
                microMarket={result.micro_market}
                neighborhood={resultPayload?.neighborhood}
              />
              <MarketPosition
                marketPosition={result.market_position}
                clusterId={result.micro_market?.cluster_id}
              />
              <CompsTable
                payload={resultPayload}
                estimate={Number(result.estimated_price)}
                onData={setCompsData}
              />
              {/* Keyed by payload so a new valuation drops all lever state. */}
              <ScenarioExplorer
                key={JSON.stringify(resultPayload)}
                basePayload={resultPayload}
                basePrice={Number(result.estimated_price)}
              />
              {provenanceParts.length > 0 && (
                <p className="provenance">{provenanceParts.join(' · ')}</p>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* Print/PDF export: screen-hidden; styles/print.css shows it for
          @media print and drops the app chrome + interactive page instead. */}
      {result && resultPayload && (
        <PrintReport
          result={result}
          payload={resultPayload}
          compsData={compsData}
          coverage={intervalCoverage}
          mae={testMae}
          provenance={provenanceParts}
          shareUrl={shareUrlFromParams(payloadToParams(resultPayload))}
        />
      )}
    </>
  )
}
