/**
 * DatasetPicker (WORKFLOW §6.2) — the active-dataset chip shown on every
 * workflow stage. Shows the active dataset's name and row×col shape; opens a
 * dropdown listing every dataset from `listDatasets` (bundled "ames" first),
 * with an upload affordance that jumps to stage 01 and inline-confirm delete
 * for deletable uploads (never window.confirm, §6.3-01).
 *
 * Self-sufficient: reads and drives the workflow context provided by
 * WorkflowShell (`useWorkflow`). Selecting a dataset re-points every stage
 * link (`?dataset=` + localStorage mirror); deleting the active dataset falls
 * back to the bundled ames record.
 *
 * The panel keeps its dropdown presentation (anchored to the chip, not the
 * ui Dialog's centered modal) but now carries Dialog-equivalent focus
 * management: focus moves into the panel on open (the active dataset's row,
 * else the first focusable, else the panel itself), Tab/Shift+Tab cycle
 * inside it, Escape closes and returns focus to the chip, and an outside
 * press closes — returning focus to the chip when the press claimed no
 * focusable target of its own (the ui Menu primitive's pointer rule).
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'
import { deleteDataset } from '../../api/workflow'
import { formatDateTime, formatNumber } from '../../format'
import { useToast } from '../Toast'
import { ErrorState } from '../StateView'
import { IconButton } from '../ui'
import BusyButton from '../shared/BusyButton'
import { SkeletonLine } from '../shared/Skeleton'
import { useWorkflow } from '../../pages/workflow/WorkflowShell'
// Picker's refined states live in the upload sheet (dataset theme) — loaded
// here because the picker renders on every workflow page, not just stage 01.
import '../../styles/workflow-upload.css'

/* Same focusable grammar as the ui Dialog primitive. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function ChevronIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export default function DatasetPicker() {
  const {
    datasetId,
    dataset,
    datasets,
    datasetsLoading,
    datasetsError,
    reloadDatasets,
    selectDataset,
  } = useWorkflow()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [confirmId, setConfirmId] = useState(null)
  const rootRef = useRef(null)
  const chipRef = useRef(null)
  const panelRef = useRef(null)
  const panelId = useId()

  /* Refs-only, so the callbacks stay stable for the [open] effects. */
  const focusPanelStart = useCallback(() => {
    const panel = panelRef.current
    if (!panel) return
    const target =
      panel.querySelector('.wf-ds-item--active .wf-ds-choose') ??
      panel.querySelector(FOCUSABLE) ??
      panel
    target.focus()
  }, [])

  const closePicker = useCallback((returnFocus) => {
    setOpen(false)
    setConfirmId(null)
    if (returnFocus) chipRef.current?.focus()
  }, [])

  // Initial focus into the freshly opened panel.
  useEffect(() => {
    if (open) focusPanelStart()
  }, [open, focusPanelStart])

  // Floating-layer focus hygiene (Dialog/Menu primitive semantics): Escape
  // closes with focus returned to the chip; Tab/Shift+Tab cycle inside the
  // panel; an outside press closes, then returns focus to the chip when the
  // press itself landed on nothing focusable.
  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      if (rootRef.current?.contains(event.target)) return
      setOpen(false)
      setConfirmId(null)
      window.setTimeout(() => {
        if (document.activeElement === document.body) chipRef.current?.focus()
      }, 0)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        /* Keep the Escape from bubbling into a containing Dialog/Menu — only
           the innermost layer closes per press (the ui Menu primitive's rule). */
        event.stopPropagation()
        closePicker(true)
        return
      }
      if (event.key !== 'Tab') return
      const panel = panelRef.current
      if (!panel) return
      const focusable = [...panel.querySelectorAll(FOCUSABLE)]
      const active = document.activeElement
      if (focusable.length === 0 || active === panel) {
        /* Empty states (skeleton / zero datasets) or focus parked on the
           panel itself: keep focus inside the dialog. */
        event.preventDefault()
        ;(focusable[0] ?? panel).focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, closePicker, focusPanelStart])

  const choose = (id) => {
    selectDataset(id)
    closePicker(true)
  }

  const remove = async (record) => {
    try {
      await deleteDataset(record.dataset_id)
      toast.success(`Deleted ${record.name}`)
      setConfirmId(null)
      if (record.dataset_id === datasetId) selectDataset('ames')
      reloadDatasets()
      // The confirm row unmounts under focus — park it on the panel's first
      // row while the refreshed list loads.
      window.setTimeout(() => {
        if (panelRef.current && !panelRef.current.contains(document.activeElement)) {
          focusPanelStart()
        }
      }, 0)
    } catch (error) {
      if (error?.name === 'AbortError') return
      // 400 (bundled) / 409 (job running) arrive as plain-language ApiErrors.
      toast.error(error?.message ?? 'Could not delete the dataset')
    }
  }

  const chipName = dataset?.name ?? (datasetsLoading ? 'Loading…' : datasetId)
  const chipMeta = dataset
    ? `${formatNumber(dataset.n_rows, 0)} × ${formatNumber(dataset.n_cols, 0)}`
    : null

  return (
    <div className="wf-ds" ref={rootRef}>
      <button
        type="button"
        className="wf-ds-chip"
        ref={chipRef}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
        title="Switch the active workflow dataset"
      >
        <span className="wf-ds-chip-name">{chipName}</span>
        {chipMeta && <span className="wf-ds-chip-meta mono">{chipMeta}</span>}
        <ChevronIcon />
      </button>

      {open && (
        <div
          className="wf-ds-panel"
          role="dialog"
          aria-label="Choose the active dataset"
          id={panelId}
          ref={panelRef}
          tabIndex={-1}
        >
          <div className="wf-ds-head">
            <span className="wf-ds-title">Active dataset</span>
            <span className="wf-ds-head-side">
              {datasets && <span className="wf-ds-count mono">{datasets.length}</span>}
              <IconButton
                icon="close"
                label="Close dataset picker"
                size="sm"
                onClick={() => closePicker(true)}
              />
            </span>
          </div>

          {datasetsLoading && (
            <div className="wf-ds-status" aria-hidden="true">
              <SkeletonLine width="72%" />
              <SkeletonLine width="54%" />
            </div>
          )}
          {datasetsError && (
            <div className="wf-ds-status">
              <ErrorState
                error={datasetsError}
                onRetry={reloadDatasets}
                title="Couldn't load datasets"
              />
            </div>
          )}
          {datasets && datasets.length === 0 && (
            <p className="wf-ds-status note">No datasets yet — upload a CSV in stage 01.</p>
          )}
          {datasets && datasets.length > 0 && (
            <ul className="wf-ds-list">
              {datasets.map((record) => {
                const active = record.dataset_id === datasetId
                const confirming = confirmId === record.dataset_id
                return (
                  <li
                    key={record.dataset_id}
                    className={`wf-ds-item${active ? ' wf-ds-item--active' : ''}`}
                  >
                    <button
                      type="button"
                      className="wf-ds-choose"
                      onClick={() => choose(record.dataset_id)}
                      aria-current={active || undefined}
                    >
                      <span className="wf-ds-row">
                        <span className="wf-ds-name">{record.name}</span>
                        <span
                          className={`badge ${record.source === 'bundled' ? 'badge-accent' : 'badge-muted'}`}
                        >
                          {record.source}
                        </span>
                        {/* Active record: a check glyph at the row's trailing edge —
                            the wash/bar alone would be a colour-only signal. */}
                        {active && (
                          <span className="wf-ds-active-mark" aria-hidden="true">
                            <svg
                              width="12"
                              height="12"
                              viewBox="0 0 12 12"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.5"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <path d="M2.25 6.25 4.75 8.75 9.75 3.25" />
                            </svg>
                          </span>
                        )}
                      </span>
                      <span className="wf-ds-meta mono">
                        {formatNumber(record.n_rows, 0)} × {formatNumber(record.n_cols, 0)}
                        {' · '}
                        {formatDateTime(record.created_at)}
                      </span>
                    </button>
                    {record.deletable && !confirming && (
                      <button
                        type="button"
                        className="wf-ds-delete"
                        aria-label={`Delete dataset ${record.name}`}
                        title={`Delete ${record.name}`}
                        onClick={() => setConfirmId(record.dataset_id)}
                      >
                        Delete
                      </button>
                    )}
                    {confirming && (
                      <div className="wf-ds-confirm" role="alert">
                        <span>
                          Delete <strong>{record.name}</strong>? Its sandbox models go with it.
                        </span>
                        <span className="wf-ds-confirm-actions">
                          <BusyButton
                            className="btn btn-sm btn-secondary"
                            busyLabel="Deleting…"
                            onClick={() => remove(record)}
                          >
                            Delete
                          </BusyButton>
                          <button
                            type="button"
                            className="btn btn-sm btn-secondary"
                            onClick={() => setConfirmId(null)}
                          >
                            Cancel
                          </button>
                        </span>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          <div className="wf-ds-foot">
            <Link
              to={`/workflow/01-upload?dataset=${datasetId}`}
              onClick={() => setOpen(false)}
            >
              Upload a new CSV
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}
