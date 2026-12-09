/**
 * Share-link serializer (SPEC §7.7): the Valuation page's full current form
 * state ↔ the URL query string, plus the clipboard write behind the "Copy
 * share link" control. Serialization reuses the canonical pipeline —
 * buildPayload (blank optional fields drop out, types normalize) +
 * payloadToParams — so a copied link is byte-identical to the URL mirrored on
 * submit, and parseUrlValues restores it with the same validate-and-drop
 * rules (the ?neighborhood= handshake stays one case of it, AUDIT §6.11).
 * Client-only state — no backend exists for saved work (CONTRACT §5.15).
 */
import { buildPayload, payloadToParams } from './formConfig'

/** Current form values → canonical share params (drops blanks/unknowns). */
export function formValuesToShareParams(values) {
  return payloadToParams(buildPayload(values ?? {}))
}

/** Absolute share URL for the current page with the given params applied. */
export function shareUrlFromParams(params) {
  const query = params?.toString() ?? ''
  return `${window.location.origin}${window.location.pathname}${query ? `?${query}` : ''}`
}

/**
 * Clipboard write; resolves true on success. The async Clipboard API needs a
 * secure context, so a plain-http dev origin falls back to the legacy
 * execCommand path; a false result lets the caller toast the manual remedy.
 */
export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Permission denied or an insecure context — try the legacy path.
    }
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }
  area.remove()
  return copied
}
