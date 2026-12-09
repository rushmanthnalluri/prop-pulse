/**
 * Dialog — modal dialog (DS 2.0) on the APG modal pattern: role="dialog"
 * with aria-modal and a labelled title, initial focus into the panel
 * (`initialFocusRef` target → first focusable → the panel itself),
 * Tab/Shift+Tab trapped inside, Escape and backdrop-press close via
 * `onClose`, and focus returns to the previously focused element on close.
 * Rendered through a portal so stacking stays global (--z-modal, below the
 * toast tier); body scroll is locked while open.
 *
 *   <Dialog
 *     open={confirming}
 *     onClose={() => setConfirming(false)}
 *     title="Delete this dataset?"
 *     footer={
 *       <>
 *         <button type="button" className="btn btn-secondary" onClick={...}>Cancel</button>
 *         <button type="button" className="btn btn-primary" onClick={...}>Delete</button>
 *       </>
 *     }
 *   >
 *     <p>The uploaded CSV and its pipeline state are removed.</p>
 *   </Dialog>
 *
 * Pass `ariaLabel` instead of `title` when the visible copy already names
 * the dialog. Entrance motion rides --ease-out and is stilled by the global
 * prefers-reduced-motion rule in styles.css.
 */
import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import IconButton from './IconButton'

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export default function Dialog({
  open,
  onClose,
  title,
  ariaLabel,
  children,
  footer,
  closeLabel = 'Close',
  initialFocusRef,
  className,
}) {
  const panelRef = useRef(null)
  const restoreRef = useRef(null)
  const titleId = useId()
  /* Handler/prop mirrors so the open/close effect keys on `open` alone —
     re-renders with a fresh inline onClose must not re-run setup (which
     would steal focus back mid-session). */
  const onCloseRef = useRef(onClose)
  const initialFocusPropRef = useRef(initialFocusRef)
  useEffect(() => {
    onCloseRef.current = onClose
    initialFocusPropRef.current = initialFocusRef
  })

  useEffect(() => {
    if (!open) return undefined
    restoreRef.current = document.activeElement
    const panel = panelRef.current
    const target =
      initialFocusPropRef.current?.current ?? panel?.querySelector(FOCUSABLE) ?? panel
    target?.focus()

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current?.()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = panelRef.current ? [...panelRef.current.querySelectorAll(FOCUSABLE)] : []
      if (focusable.length === 0) {
        event.preventDefault()
        panelRef.current?.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || !panelRef.current?.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !panelRef.current?.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      const restore = restoreRef.current
      if (restore && typeof restore.focus === 'function' && restore.isConnected) {
        restore.focus()
      }
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <div
      className="ui-dialog-overlay"
      onMouseDown={(event) => {
        /* Backdrop press only — a press that started inside the panel and
           released on the overlay is a text-selection drag, not a close. */
        if (event.target === event.currentTarget) onCloseRef.current?.()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : ariaLabel}
        tabIndex={-1}
        className={['ui-dialog-panel', className].filter(Boolean).join(' ')}
      >
        <div className="ui-dialog-head">
          {title ? (
            <h2 className="ui-dialog-title" id={titleId}>
              {title}
            </h2>
          ) : (
            <span aria-hidden="true" />
          )}
          <IconButton icon="close" label={closeLabel} onClick={() => onCloseRef.current?.()} />
        </div>
        <div className="ui-dialog-body">{children}</div>
        {footer && <div className="ui-dialog-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}
