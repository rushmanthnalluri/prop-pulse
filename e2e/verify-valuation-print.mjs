/**
 * THROWAWAY verification for the Valuation 2.0 slice (runs against the
 * throwaway stack :8033/:5433 — NOT the e2e suite ports). Covers:
 *  1. full predict journey at 1440x900 (pinned DOM hooks + no NaN/undefined)
 *  2. tail-stick form (void fix): geometry while the rail scrolls
 *  3. rail skeleton contrast (delayed /predict to hold the loading state)
 *  4. emulateMedia('print') computed-style light-scheme checks
 *  5. REAL page.pdf() text-fill analysis — proves dark-on-white output
 *  6. share-link roundtrip
 *  7. 390x844: band-scale stacking, factor names, full-width submit row
 * Exit code 1 on any failure.
 */
import { chromium } from '@playwright/test'
import { inflateSync } from 'node:zlib'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fillValuationForm } from './helpers/ui.js'

const BASE = 'http://localhost:5433'
const OUT = fileURLToPath(new URL('./verify-out/', import.meta.url))
mkdirSync(OUT, { recursive: true })

const PROPERTY = {
  neighborhood: 'NridgHt', house_style: '2Story', bedrooms: 4, full_bath: 2, half_bath: 1,
  bsmt_full_bath: 1, gr_liv_area: 2200, lot_area: 11000, total_bsmt_sf: 1200,
  year_built: 2003, overall_qual: 8, overall_cond: 5, garage_cars: 2, fireplaces: 1,
}

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

/** Parse a Chrome PDF buffer: inflate every stream, collect RGB fill ops
 *  (`r g b rg`) from streams that draw text, bucket near-white vs dark. */
function analyzePdf(path) {
  const buf = readFileSync(path)
  const text = buf.toString('latin1')
  const streams = []
  const re = /stream\r?\n/g
  let m
  while ((m = re.exec(text)) !== null) {
    const end = text.indexOf('endstream', m.index)
    if (end === -1) continue
    const raw = buf.subarray(m.index + m[0].length, end)
    try {
      streams.push(inflateSync(raw).toString('latin1'))
    } catch {
      /* uncompressed or image stream — skip */
    }
  }
  let nearWhite = 0
  let dark = 0
  let other = 0
  let textOps = 0
  const fills = new Set()
  const bucket = (r, g, b) => {
    fills.add(`${r.toFixed(3)},${g.toFixed(3)},${b.toFixed(3)}`)
    if (r > 0.85 && g > 0.85 && b > 0.85) nearWhite += 1
    else if (r < 0.45 && g < 0.45 && b < 0.45) dark += 1
    else other += 1
  }
  for (const s of streams) {
    if (!s.includes('BT')) continue
    textOps += (s.match(/BT/g) || []).length
    // RGB nonstroking fills: `r g b rg`; grayscale fills: `v g`.
    for (const fm of s.matchAll(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg\b/g)) {
      bucket(Number(fm[1]), Number(fm[2]), Number(fm[3]))
    }
    for (const fm of s.matchAll(/([\d.]+)\s+g\b/g)) {
      const v = Number(fm[1])
      bucket(v, v, v)
    }
  }
  return { nearWhite, dark, other, textOps, fills: [...fills].sort() }
}

const browser = await chromium.launch()
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  permissions: ['clipboard-read', 'clipboard-write'],
})
const page = await context.newPage()

/* --- 1. predict journey at 1440 ------------------------------------------ */
await page.goto(`${BASE}/valuation`)
await page.waitForSelector('form.valuation-form')
check('form renders (form.valuation-form[noValidate])', await page.locator('form.valuation-form[novalidate]').count() === 1)
await fillValuationForm(page, PROPERTY)
await page.getByRole('button', { name: 'Estimate value' }).click()
const rail = page.locator('.valuation-rail')
await rail.locator('.result-price').waitFor({ timeout: 90_000 })
const price = await rail.locator('.result-price').innerText()
check('estimate renders as $ figure', /\$[\d,]+/.test(price), price)
check('band role=img aria-label', /~80% range \$[\d,]+ to \$[\d,]+, estimate \$[\d,]+/.test(await rail.locator('.band').getAttribute('aria-label')))
check('.band-scale span x3', (await rail.locator('.band-scale span').count()) === 3)
check('.result-track role=meter aria-valuenow', Number(await rail.locator('.result-track').getAttribute('aria-valuenow')) >= 0)
const verdictBadge = await rail.locator('.result-kicker-row .badge').innerText()
check('verdict badge text', /likely fast sale|slower sale/i.test(verdictBadge), verdictBadge)
check('.mm-label non-empty', (await rail.locator('.mm-label').innerText()).trim().length > 0)
check('.kv dd >=4 in rail', (await rail.locator('.kv dd').count()) >= 4)
check('.factor-list .factor-row x5', (await rail.locator('.factor-list .factor-row').count()) === 5)
check('.position-marker x3', (await rail.locator('.position-marker').count()) === 3)
check('position-scale aria-label', /Estimate \$[\d.]+ per sqft/.test(await rail.locator('.position-scale').getAttribute('aria-label')))
await page.locator('.panel', { hasText: 'Comparable sales' }).locator('.table tbody tr').first().waitFor({ timeout: 60_000 })
check('comps .table tbody tr x5', (await page.locator('.panel', { hasText: 'Comparable sales' }).locator('.table tbody tr').count()) === 5)
check('what-if input[type=range] x7', (await page.locator('.panel', { hasText: 'What-if scenarios' }).locator('input[type=range]').count()) === 7)
check('#lever-overall_qual exists', (await page.locator('#lever-overall_qual').count()) === 1)
check('.provenance model/feature line', /ridge|feature/i.test(await rail.locator('.provenance').innerText()))
const railText = await rail.innerText()
check('rail never NaN/undefined/null', !/NaN|undefined|null/.test(railText))
check('.valuation-grid scope class present', (await page.locator('.predict-grid.valuation-grid').count()) === 1)
check('.print-report attached + hidden on screen', await page.locator('.print-report').isHidden())
check('.print-price byte-equals rail price', (await page.locator('.print-report .print-price').innerText()) === price)
const footnotes = await page.locator('.print-footnotes').innerText()
check('print footnotes carry both caveats', footnotes.includes('sale-speed target is simulated') && footnotes.includes('2006–2008 training sales'))

/* --- 2. tail-stick form geometry ------------------------------------------ */
const stick = await page.evaluate(() => {
  const form = document.querySelector('.valuation-grid > form.valuation-form')
  const inline = form.style.getPropertyValue('--form-stick-top')
  const computed = getComputedStyle(form)
  return { inline, position: computed.position, top: computed.top, formH: form.offsetHeight, winH: window.innerHeight }
})
check('form is sticky with measured --form-stick-top', stick.position === 'sticky' && stick.inline.endsWith('px'), JSON.stringify(stick))
// Scroll deep into the rail: the form's tail must ride the viewport bottom.
await page.locator('.panel', { hasText: 'What-if scenarios' }).scrollIntoViewIfNeeded()
await page.waitForTimeout(300)
const geo = await page.evaluate(() => {
  const form = document.querySelector('.valuation-grid > form.valuation-form')
  const submit = form.querySelector('.submit-row')
  const fr = form.getBoundingClientRect()
  const sr = submit.getBoundingClientRect()
  return { formTop: fr.top, formBottom: fr.bottom, submitTop: sr.top, submitBottom: sr.bottom, winH: window.innerHeight }
})
check(
  'void fix: submit row in viewport while rail scrolled',
  geo.submitTop >= 0 && geo.submitBottom <= geo.winH + 1,
  JSON.stringify(geo),
)
check('void fix: form top scrolled above viewport (tail pinned)', geo.formTop < 0)
await page.screenshot({ path: `${OUT}tail-stick-1440.png` })
// Focus scroll still works: clicking a top field brings it into view.
// (Form-scoped: the scenario lever shares the accessible name once a result
// is on screen — same strict-mode rule as the e2e suite.)
await page.locator('form.valuation-form').getByLabel('Living area (sq ft)').click()
const focusGeo = await page.evaluate(() => {
  const r = document.activeElement.getBoundingClientRect()
  return { tag: document.activeElement.tagName, top: r.top, bottom: r.bottom, winH: window.innerHeight }
})
check('focused top field visible in viewport', focusGeo.top >= 0 && focusGeo.bottom <= focusGeo.winH, JSON.stringify(focusGeo))

/* --- 3. skeleton contrast (fresh page; delayed /predict holds the load) --- */
const page2 = await context.newPage()
await page2.route('**/predict', async (route) => {
  await new Promise((r) => setTimeout(r, 2500))
  await route.continue()
})
await page2.goto(`${BASE}/valuation`)
await fillValuationForm(page2, PROPERTY)
await page2.getByRole('button', { name: 'Estimate value' }).click()
const skel = page2.locator('.valuation-rail .skeleton').first()
await skel.waitFor({ timeout: 15_000 })
const skelStyle = await skel.evaluate((el) => {
  const cs = getComputedStyle(el)
  return { bg: cs.backgroundColor, border: cs.borderTopWidth + ' ' + cs.borderTopColor }
})
check('rail skeleton contrast bumped (elevated + hairline)', skelStyle.bg === 'rgb(32, 37, 33)' && skelStyle.border.startsWith('1px'), JSON.stringify(skelStyle))
await page2.close()

/* --- 4. emulateMedia('print') computed-style light scheme ------------------ */
await page.emulateMedia({ media: 'print' })
const printStyles = await page.evaluate(() => {
  const cs = (sel, prop) => {
    const el = document.querySelector(sel)
    return el ? getComputedStyle(el)[prop] : null
  }
  return {
    reportColor: cs('.print-report', 'color'),
    reportBg: cs('.print-report', 'backgroundColor'),
    bodyBg: getComputedStyle(document.body).backgroundColor,
    priceColor: cs('.print-price', 'color'),
    titleColor: cs('.print-title', 'color'),
    noteColor: cs('.print-note', 'color'),
    badgeColor: cs('.print-badge', 'color'),
    badgeBorder: cs('.print-badge', 'borderTopColor'),
    headBorder: cs('.print-head', 'borderBottomColor'),
    tdBorder: cs('.print-table td', 'borderBottomColor'),
    factDt: cs('.print-fact dt', 'color'),
    gridDisplay: cs('.predict-grid', 'display'),
    reportDisplay: cs('.print-report', 'display'),
  }
})
check('print: report text is near-black ink', printStyles.reportColor === 'rgb(27, 30, 27)', printStyles.reportColor)
check('print: report + body background white', printStyles.reportBg === 'rgb(255, 255, 255)' && printStyles.bodyBg === 'rgb(255, 255, 255)', `${printStyles.reportBg} / ${printStyles.bodyBg}`)
check('print: price dark', printStyles.priceColor === 'rgb(27, 30, 27)', printStyles.priceColor)
check('print: section titles dark grey', printStyles.titleColor === 'rgb(106, 112, 104)', printStyles.titleColor)
check('print: notes secondary dark', printStyles.noteColor === 'rgb(76, 82, 75)', printStyles.noteColor)
check('print: badge deepened amber (text + border)', printStyles.badgeColor === 'rgb(138, 100, 19)' && printStyles.badgeBorder === 'rgb(138, 100, 19)', `${printStyles.badgeColor} / ${printStyles.badgeBorder}`)
check('print: head rule dark', printStyles.headBorder === 'rgb(27, 30, 27)', printStyles.headBorder)
check('print: table hairline light', printStyles.tdBorder === 'rgb(201, 204, 198)', printStyles.tdBorder)
check('print: fact labels dark grey', printStyles.factDt === 'rgb(106, 112, 104)', printStyles.factDt)
check('print: .predict-grid hidden, report visible', printStyles.gridDisplay === 'none' && printStyles.reportDisplay === 'block')
check('print: shell header hidden (new app-shell chrome)', await page.evaluate(() => getComputedStyle(document.querySelector('.shell-header')).display === 'none'))
await page.screenshot({ path: `${OUT}print-emulated-1440.png`, fullPage: true })
await page.emulateMedia({ media: 'screen' })

/* --- 5. REAL page.pdf() — text-fill analysis ------------------------------- */
const pdfPath = join(OUT, 'valuation-report.pdf')
writeFileSync(pdfPath, await page.pdf({ format: 'A4' }))
const pdf = analyzePdf(pdfPath)
console.log('   pdf fills:', pdf.fills.join(' | '))
check('pdf: text ops present', pdf.textOps > 50, `${pdf.textOps} BT blocks`)
check('pdf: ZERO near-white text fills (was 2,520 in #EFF0EB)', pdf.nearWhite === 0, `nearWhite=${pdf.nearWhite} dark=${pdf.dark} other=${pdf.other}`)
check('pdf: dark ink fills dominate', pdf.dark > 100, `dark=${pdf.dark}`)

/* --- 6. share-link roundtrip ----------------------------------------------- */
await page.locator('form.valuation-form').getByLabel('Living area (sq ft)').fill('2400')
await page.getByRole('button', { name: 'Copy share link' }).click()
await page.waitForURL(/[?&]neighborhood=NridgHt(&|$)/)
const shareUrl = page.url()
const params = new URL(shareUrl).searchParams
check('share link carries live form state', params.get('gr_liv_area') === '2400' && params.get('neighborhood') === 'NridgHt')
const clip = await page.evaluate(() => navigator.clipboard.readText())
check('clipboard holds the same URL', clip === shareUrl, clip.slice(0, 80))
await page.goto(shareUrl)
await page.waitForSelector('form.valuation-form')
check('share link restores form on fresh visit',
  (await page.locator('form.valuation-form').getByLabel('Living area (sq ft)').inputValue()) === '2400'
  && (await page.locator('form.valuation-form').getByLabel('Neighborhood').inputValue()) === 'NridgHt')
// Legacy handshake
await page.goto(`${BASE}/valuation?neighborhood=NAmes`)
check('legacy ?neighborhood= prefill', (await page.locator('form.valuation-form').getByLabel('Neighborhood').inputValue()) === 'NAmes')

/* --- 7. 390x844 ------------------------------------------------------------ */
await page.setViewportSize({ width: 390, height: 844 })
await page.goto(`${BASE}/valuation`)
await page.waitForSelector('form.valuation-form')
await fillValuationForm(page, PROPERTY)
await page.getByRole('button', { name: 'Estimate value' }).click()
await rail.locator('.result-price').waitFor({ timeout: 90_000 })
const scale = await page.evaluate(() => {
  const spans = [...document.querySelectorAll('.result-band .band-scale span')]
  return spans.map((s) => ({ text: s.innerText, top: Math.round(s.getBoundingClientRect().top), left: Math.round(s.getBoundingClientRect().left) }))
})
check('390: band-scale mid label stacked above low/high', scale.length === 3 && scale[1].top < scale[0].top && scale[1].top < scale[2].top, JSON.stringify(scale))
const nameOverflow = await page.evaluate(() =>
  [...document.querySelectorAll('.valuation-rail .factor-name')].map((n) => n.scrollWidth - n.clientWidth),
)
check('390: factor names not truncated', nameOverflow.every((o) => o <= 1), JSON.stringify(nameOverflow))
const submitStack = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('.valuation-form .submit-row .btn')]
  const row = document.querySelector('.valuation-form .submit-row').getBoundingClientRect()
  return btns.map((b) => ({ top: Math.round(b.getBoundingClientRect().top), w: Math.round(b.getBoundingClientRect().width), rowW: Math.round(row.width) }))
})
check(
  '390: submit row stacks full-width',
  submitStack.length === 3 && submitStack[0].top < submitStack[1].top && submitStack[1].top < submitStack[2].top
    && submitStack.every((b) => Math.abs(b.w - submitStack[0].rowW) <= 2),
  JSON.stringify(submitStack),
)
check('390: no horizontal page overflow', await page.evaluate(() => document.documentElement.scrollWidth <= 390 + 1))
await page.screenshot({ path: `${OUT}valuation-390.png`, fullPage: true })

await browser.close()
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
