/**
 * PAGE-agent probe (throwaway): drives the workflow stages against the
 * throwaway stack (backend :8077, vite :5477) and prints PASS/FAIL lines.
 * NOT part of the e2e suite — deleted after the verification run.
 *
 * Usage: node e2e/_probe_pages.mjs <section>
 *   prep    — upload a 300-row slice + train linear, print ids
 *   s01     — stage 01 upload button lifecycle
 *   s07     — stage 07 tabs a11y + keyboard nav
 *   visual  — 03/05/07/08/09 at 1440 + 390, overflow + anchors + shots
 *   cleanup — delete the probe dataset
 */
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const API = 'http://localhost:8077'
const WEB = 'http://localhost:5477'
const STATE_FILE = path.join(REPO_ROOT, 'e2e', '_probe_state.json')
const SHOTS = path.join(REPO_ROOT, 'e2e', '_probe_shots')
fs.mkdirSync(SHOTS, { recursive: true })

const section = process.argv[2]
const state = fs.existsSync(STATE_FILE)
  ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  : {}
const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2))

function buildCsv(rows) {
  const raw = fs.readFileSync(path.join(REPO_ROOT, 'data/raw/ames/train.csv'), 'utf8')
  const lines = raw.split(/\r?\n/).filter((line) => line.length > 0)
  return lines.slice(0, rows + 1).join('\n')
}

async function waitJob(jobId, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const job = await (await fetch(`${API}/workflow/jobs/${jobId}`)).json()
    if (job.status === 'done' || job.status === 'failed') return job
    await new Promise((r) => setTimeout(r, 2000))
  }
  throw new Error('job timeout')
}

let pass = 0
let fail = 0
const check = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`PASS ${name}`) }
  else { fail += 1; console.log(`FAIL ${name} ${extra}`) }
}

async function withPage(fn, viewport = { width: 1440, height: 900 }) {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport })
  page.on('pageerror', (e) => { fail += 1; console.log(`FAIL pageerror: ${e}`) })
  try {
    await fn(page)
  } finally {
    await browser.close()
  }
}

if (section === 'prep') {
  const up = await fetch(`${API}/workflow/datasets?filename=probe-slice.csv`, {
    method: 'POST',
    body: buildCsv(300),
    headers: { 'content-type': 'text/csv' },
  })
  const upJson = await up.json()
  state.datasetId = upJson.dataset_id
  const job = await fetch(`${API}/workflow/datasets/${state.datasetId}/jobs`, {
    method: 'POST',
    body: JSON.stringify({ objective: 'regression', candidates: ['linear'] }),
    headers: { 'content-type': 'application/json' },
  })
  const jobJson = await job.json()
  state.jobId = jobJson.job_id
  const done = await waitJob(state.jobId)
  state.rmsle = done.results?.linear?.val_metrics?.rmsle
  saveState()
  console.log('prepared:', JSON.stringify(state))
} else if (section === 'cleanup') {
  if (state.datasetId) {
    const r = await fetch(`${API}/workflow/datasets/${state.datasetId}`, { method: 'DELETE' })
    console.log(`deleted ${state.datasetId}: ${r.status}`)
  }
  fs.rmSync(STATE_FILE, { force: true })
} else if (section === 's01') {
  await withPage(async (page) => {
    await page.goto(`${WEB}/workflow/01-upload?dataset=ames`)
    await page.locator('.upload-drop').waitFor()
    const btn = page.getByRole('button', { name: 'Upload dataset' })
    check('s01 initial disabled', await btn.isDisabled())
    const op = await btn.evaluate((el) => getComputedStyle(el).opacity)
    check('s01 initial dimmed', op === '0.55', `opacity=${op}`)

    await page.locator('.upload-drop input[type="file"]').setInputFiles({
      name: 'probe-upload.csv', mimeType: 'text/csv', buffer: Buffer.from(buildCsv(120), 'utf8'),
    })
    check('s01 enabled after staging', await btn.isEnabled())
    await page.locator('.upload-drop-filename').waitFor({ state: 'visible' })

    await btn.click()
    await page.locator('.wfu-report--ok').waitFor()
    check('s01 report ok visible', await page.locator('.wfu-report--ok').isVisible())
    const upId = /dataset=(ds_[0-9a-f]{8})/.exec(page.url())?.[1]
    check('s01 url swapped', Boolean(upId), page.url())

    // The audit's bug: after success, no file staged — button must read disabled+dim.
    await page.waitForTimeout(400)
    const after = await btn.evaluate((el) => ({
      disabled: el.disabled,
      opacity: getComputedStyle(el).opacity,
      bg: getComputedStyle(el).backgroundColor,
    }))
    check('s01 disabled after success', after.disabled === true, JSON.stringify(after))
    check('s01 dimmed after success', after.opacity === '0.55', JSON.stringify(after))
    const fname = await page.locator('.upload-drop-filename').textContent()
    check('s01 dropzone cleared', (fname ?? '').trim() === '', JSON.stringify(fname))
    await page.screenshot({ path: path.join(SHOTS, 's01-after-upload.png'), fullPage: false })

    // Re-stage a file → enabled again.
    await page.locator('.upload-drop input[type="file"]').setInputFiles({
      name: 'probe-upload-2.csv', mimeType: 'text/csv', buffer: Buffer.from(buildCsv(120), 'utf8'),
    })
    check('s01 re-enabled on new file', await btn.isEnabled())

    if (upId) {
      const r = await fetch(`${API}/workflow/datasets/${upId}`, { method: 'DELETE' })
      console.log(`cleanup upload ${upId}: ${r.status}`)
    }
  })
} else if (section === 's07') {
  await withPage(async (page) => {
    await page.goto(`${WEB}/workflow/07-train?dataset=${state.datasetId}`)
    await page.locator('.wf-candidates').first().waitFor()

    const tabs = page.locator('.wf-tab')
    check('s07 .wf-tab count 3', (await tabs.count()) === 3, `count=${await tabs.count()}`)
    const cls = page.locator('.wf-tab', { hasText: 'Classification' })
    check('s07 classification badge', await cls.locator('.wf-sim-badge').isVisible())

    // APG wiring: roles, roving tabindex, aria-controls/tabpanel pairing.
    const tabButtons = page.locator('[role="tab"]')
    check('s07 role=tab count 3', (await tabButtons.count()) === 3)
    const wiring = await tabButtons.evaluateAll((els) =>
      els.map((el) => ({
        selected: el.getAttribute('aria-selected'),
        tabIndex: el.tabIndex,
        controls: el.getAttribute('aria-controls'),
        id: el.id,
      })),
    )
    check('s07 roving tabindex', wiring.map((w) => w.tabIndex).join(',') === '0,-1,-1', JSON.stringify(wiring))
    const panels = page.locator('[role="tabpanel"]')
    check('s07 tabpanel count 3', (await panels.count()) === 3)
    const panelIds = await panels.evaluateAll((els) => els.map((el) => el.id))
    check('s07 aria-controls↔panel', wiring.every((w, i) => w.controls === panelIds[i]), JSON.stringify({ wiring, panelIds }))
    const hiddenStates = await panels.evaluateAll((els) => els.map((el) => el.hidden))
    check('s07 only active panel visible', hiddenStates.join(',') === 'false,true,true', JSON.stringify(hiddenStates))

    // Keyboard: ArrowRight moves selection+focus; End → last; Home → first.
    await tabButtons.first().focus()
    await page.keyboard.press('ArrowRight')
    let active = await page.evaluate(() => ({
      cls: document.activeElement?.textContent ?? '',
      selected: document.activeElement?.getAttribute('aria-selected'),
      tabIndex: document.activeElement?.tabIndex,
    }))
    check('s07 ArrowRight→Classification', active.cls.includes('Classification') && active.selected === 'true' && active.tabIndex === 0, JSON.stringify(active))
    // classification panel now visible, sim note inside
    check('s07 classification panel shows', await page.locator('[role="tabpanel"]:not([hidden]) .wf-sim-note').isVisible())
    await page.keyboard.press('End')
    active = await page.evaluate(() => document.activeElement?.textContent ?? '')
    check('s07 End→Clustering', active.includes('Clustering'), JSON.stringify(active))
    await page.keyboard.press('ArrowRight')
    active = await page.evaluate(() => document.activeElement?.textContent ?? '')
    check('s07 ArrowRight wraps→Regression', active.includes('Regression'), JSON.stringify(active))
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Home')
    active = await page.evaluate(() => document.activeElement?.textContent ?? '')
    check('s07 Home→Regression', active.includes('Regression'), JSON.stringify(active))
    const hidden2 = await panels.evaluateAll((els) => els.map((el) => el.hidden))
    check('s07 panels follow selection', hidden2.join(',') === 'false,true,true', JSON.stringify(hidden2))

    // regression candidates still toggleable in the visible panel
    await page.locator('.wf-check', { hasText: 'ridge' }).locator('input').setChecked(false)
    const checked = await page.locator('.wf-check', { hasText: 'ridge' }).locator('input').isChecked()
    check('s07 candidate toggle works', checked === false)
    // restore
    await page.locator('.wf-check', { hasText: 'ridge' }).locator('input').setChecked(true)
    await page.screenshot({ path: path.join(SHOTS, 's07-tabs-1440.png') })
  })
} else if (section === 'visual') {
  const ds = state.datasetId
  // ---- desktop 1440 pass
  await withPage(async (page) => {
    await page.goto(`${WEB}/workflow/03-stats?dataset=ames`)
    await page.locator('.table-scroll.scroll-68 tbody tr').first().waitFor()
    check('s03 38 rows', (await page.locator('.table-scroll.scroll-68 tbody tr').count()) === 38)
    const sp = page.locator('.table-scroll.scroll-68 tbody tr', { hasText: 'SalePrice' })
    check('s03 SalePrice target badge', (await sp.locator('.badge').textContent()) === 'target')
    await page.screenshot({ path: path.join(SHOTS, 's03-stats-1440.png') })
    // sticky-col zebra seam probe: computed bg of even-row sticky col vs even-row plain cell
    const seam = await page.evaluate(() => {
      const row = document.querySelectorAll('.scroll-68 .table tbody tr')[1]
      const sticky = row.querySelector('.sticky-col')
      const plain = row.querySelector('td:not(.sticky-col)')
      return { sticky: getComputedStyle(sticky).backgroundColor, plain: getComputedStyle(plain).backgroundColor }
    })
    console.log('s03 zebra sticky vs plain (even row):', JSON.stringify(seam))

    await page.goto(`${WEB}/workflow/05-viz?dataset=ames`)
    await page.locator('.heat-cell').first().waitFor()
    check('s05 heat cells 441', (await page.locator('.heat-cell').count()) === 441)
    check('s05 first row label OverallQual', (await page.locator('.heat-row-label').first().textContent()) === 'OverallQual')
    check('s05 viz-nav ×4', (await page.locator('.viz-nav a').count()) === 4)
    const scatterRows = await page.locator('.visually-hidden table', { hasText: 'Scatter points: GrLivArea versus SalePrice' }).locator('tbody tr').count()
    check('s05 scatter SR ×1460', scatterRows === 1460, `rows=${scatterRows}`)
    await page.screenshot({ path: path.join(SHOTS, 's05-heat-1440.png') })

    await page.goto(`${WEB}/workflow/08-evaluate?dataset=${ds}&job=${state.jobId}`)
    await page.locator('#wf-eval-job').waitFor()
    check('s08 job deep-linked', (await page.locator('#wf-eval-job').inputValue()) === state.jobId)
    check('s08 candidate linear', (await page.locator('#wf-eval-candidate').inputValue()) === 'linear')
    await page.locator('.chart-card').first().waitFor()
    check('s08 ≥3 SR tables', (await page.locator('.visually-hidden table').count()) >= 3)
    await page.screenshot({ path: path.join(SHOTS, 's08-1440.png') })

    await page.goto(`${WEB}/workflow/09-predict?dataset=${ds}`)
    await page.locator('#wf-sb-job').waitFor()
    const blankNotes = await page.locator('p.note', { hasText: 'fall back to the model' }).count()
    check('s09 single blank-fields note', blankNotes === 1, `count=${blankNotes}`)
    await page.getByRole('button', { name: 'Load example property' }).click()
    await page.getByRole('button', { name: 'Predict with sandbox model' }).click()
    await page.locator('.wf-result-price').waitFor()
    check('s09 result price visible', await page.locator('.wf-result-price').isVisible())
    check('s09 provenance verbatim', (await page.locator('.wf-prov-label').textContent()) ===
      'Sandbox model — trained on the bundled Ames Housing dataset; not the PropPulse champion.')
    check('s09 meta carries job', (await page.locator('.wf-result-meta').textContent()).includes(state.jobId))
    await page.screenshot({ path: path.join(SHOTS, 's09-result-1440.png') })
  })

  // ---- phone 390 pass: horizontal overflow per stage + select geometry
  await withPage(async (page) => {
    const stages = {
      '01-upload': '.upload-drop',
      '03-stats': '.table-scroll.scroll-68 tbody tr',
      '05-viz': '.heat-cell',
      '07-train': '.wf-candidates',
    }
    for (const [slug, anchor] of Object.entries(stages)) {
      await page.goto(`${WEB}/workflow/${slug}?dataset=ames`)
      await page.locator(anchor).first().waitFor()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      check(`390 ${slug} no overflow`, overflow <= 1, `+${overflow}px`)
    }
    await page.goto(`${WEB}/workflow/08-evaluate?dataset=${ds}&job=${state.jobId}`)
    await page.locator('#wf-eval-job').waitFor()
    await page.locator('.chart-card').first().waitFor()
    let overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    check('390 08-evaluate no overflow', overflow <= 1, `+${overflow}px`)
    const geo = await page.evaluate(() => {
      const job = document.querySelector('#wf-eval-job')
      const cand = document.querySelector('#wf-eval-candidate')
      const j = job.getBoundingClientRect()
      const c = cand.getBoundingClientRect()
      return {
        jobW: Math.round(j.width), candW: Math.round(c.width),
        jobRight: Math.round(j.right), vw: document.documentElement.clientWidth,
        jobScrollW: job.scrollWidth, jobClientW: job.clientWidth,
      }
    })
    check('390 08 selects within viewport', geo.jobRight <= geo.vw, JSON.stringify(geo))
    await page.screenshot({ path: path.join(SHOTS, 's08-390.png'), fullPage: true })

    await page.goto(`${WEB}/workflow/09-predict?dataset=${ds}`)
    await page.locator('#wf-sb-job').waitFor()
    overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    check('390 09-predict no overflow', overflow <= 1, `+${overflow}px`)
    await page.screenshot({ path: path.join(SHOTS, 's09-390.png'), fullPage: true })

    // stage 07 tabs strip at 390 — scroll affordance + no wrap
    await page.goto(`${WEB}/workflow/07-train?dataset=ames`)
    await page.locator('.wf-candidates').first().waitFor()
    const strip = await page.evaluate(() => {
      const list = document.querySelector('.wf-tabs .ui-tablist')
      const r = list.getBoundingClientRect()
      return { h: Math.round(r.height), scrollW: list.scrollWidth, clientW: list.clientWidth }
    })
    check('390 07 tab strip single-row scroll', strip.h < 60 && strip.scrollW > strip.clientW, JSON.stringify(strip))
    await page.screenshot({ path: path.join(SHOTS, 's07-390.png') })
  }, { width: 390, height: 844 })
}

if (section && section !== 'prep' && section !== 'cleanup') {
  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail > 0 ? 1 : 0)
}
