/**
 * Wave-13 browser coverage (live stack — backend :8200, Vite dev :5300, both
 * started externally per reports/E2E.md): the valuation page's share link and
 * print/PDF export added in wave 13.
 *
 * Scenarios (sequential, workers 1):
 *   1. share-link roundtrip — fill + predict, diverge the live form from the
 *      submitted payload, "Copy share link" → address bar carries the
 *      serialized LIVE form state, fresh navigation to that URL restores the
 *      form (selects + text inputs spot-checked)
 *   2. legacy prefill — the ?neighborhood=NAmes handshake still pre-selects
 *      the form's neighborhood (the share serializer generalizes it, AUDIT
 *      §6.11; the unknown-code branch lives in dashboard.spec.js)
 *   3. print export — the print-only .print-report carries the exact estimate
 *      and both mandated caveats (simulated target, 2006–2008 training
 *      window), and print.css is loaded: emulating @media print swaps the app
 *      for the report. The native print dialog is never driven.
 */
import { test, expect } from '@playwright/test'
import { ensureBackend } from '../helpers/backend.js'
import { fillValuationForm } from '../helpers/ui.js'

/** Same realistic, in-range property as dashboard.spec.js's pinned payload. */
const PROPERTY = {
  neighborhood: 'NridgHt', house_style: '2Story', bedrooms: 4, full_bath: 2, half_bath: 1,
  bsmt_full_bath: 1, gr_liv_area: 2200, lot_area: 11000, total_bsmt_sf: 1200,
  year_built: 2003, overall_qual: 8, overall_cond: 5, garage_cars: 2, fireplaces: 1,
}

test.beforeAll(async () => {
  await ensureBackend()
})

test('share-link roundtrip: copied link serializes the live form and restores it on a fresh visit', async ({ page }) => {
  await page.goto('/valuation')
  await fillValuationForm(page, PROPERTY)
  await page.getByRole('button', { name: 'Estimate value' }).click()
  await expect(page.locator('.valuation-rail .result-price')).toHaveText(/\$[\d,]+/, { timeout: 60_000 })

  // Diverge the live form from the submitted payload: the copied link must
  // carry the live values (2,400), not the submitted ones (2,200).
  const form = page.locator('form.valuation-form')
  await form.getByLabel('Living area (sq ft)').fill('2400')

  await page.getByRole('button', { name: 'Copy share link' }).click()
  await expect(page).toHaveURL(/[?&]neighborhood=NridgHt(&|$)/)
  const params = new URL(page.url()).searchParams
  expect(params.get('neighborhood')).toBe('NridgHt')
  expect(params.get('house_style')).toBe('2Story')
  expect(params.get('gr_liv_area')).toBe('2400')
  expect(params.get('year_built')).toBe('2003')

  // Fresh visit to the copied link restores the full form state.
  await page.goto(page.url())
  await expect(page.getByRole('heading', { name: 'Value a property' })).toBeVisible()
  // Non-text controls (selects) — both differ from the form defaults.
  await expect(form.getByLabel('Neighborhood')).toHaveValue('NridgHt')
  await expect(form.getByLabel('House style')).toHaveValue('2Story')
  await expect(form.getByLabel('Living area (sq ft)')).toHaveValue('2400')
  await expect(form.getByLabel('Bedrooms')).toHaveValue('4')
  await expect(form.getByLabel('Year built')).toHaveValue('2003')
})

test('legacy prefill: /valuation?neighborhood=NAmes still pre-selects the neighborhood', async ({ page }) => {
  await page.goto('/valuation?neighborhood=NAmes')
  await expect(page.getByRole('heading', { name: 'Value a property' })).toBeVisible()
  await expect(
    page.locator('form.valuation-form').getByLabel('Neighborhood'),
  ).toHaveValue('NAmes')
})

test('print export: print-only report carries the estimate and both mandated caveats', async ({ page }) => {
  await page.goto('/valuation')
  await fillValuationForm(page, PROPERTY)
  await page.getByRole('button', { name: 'Estimate value' }).click()

  const rail = page.locator('.valuation-rail')
  await expect(rail.locator('.result-price')).toHaveText(/\$[\d,]+/, { timeout: 60_000 })
  await expect(page.getByRole('button', { name: 'Print / save as PDF' })).toBeVisible()

  const report = page.locator('.print-report')
  await expect(report).toBeAttached()
  // print.css keeps the report off-screen (proof the stylesheet is loaded).
  await expect(report).toBeHidden()

  // The exact on-screen estimate renders in the report's price line.
  const price = await rail.locator('.result-price').innerText()
  await expect(report.locator('.print-price')).toHaveText(price)

  // Both mandated honesty caveats are unconditional footnote copy.
  const footnotes = report.locator('.print-footnotes')
  await expect(footnotes).toContainText('sale-speed target is simulated')
  await expect(footnotes).toContainText('2006–2008 training sales')

  // Emulated @media print: the report takes the sheet, the app drops out
  // (print.css `body:has(.print-report)` rules) — no print dialog driven.
  await page.emulateMedia({ media: 'print' })
  await expect(report).toBeVisible()
  await expect(page.locator('.predict-grid')).toBeHidden()
  await page.emulateMedia({ media: 'screen' })
  await expect(report).toBeHidden()
})
