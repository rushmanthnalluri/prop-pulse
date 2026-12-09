/**
 * PRINT / PDF EXPORT — the valuation report rendered only for `@media print`
 * (styles/print.css keeps it `display: none` on screen; the page's "Print /
 * save as PDF" action just calls window.print()). A curated single-column
 * document rather than the interactive rail: subject summary → estimate +
 * ~80% range → sale probability → market position → top factors → comps
 * summary → honesty footnotes. The two mandated caveats (simulated target,
 * ADR-3; the 2006–2008 training window) are unconditional footnote copy —
 * they must survive every print.
 *
 * Additive-only consumption, same rule as the screen rail: every figure is
 * guarded and its row/section simply drops when the response lacks it; the
 * comps summary renders from the response CompsTable already fetched (lifted
 * via its onData prop) — the report never fires its own request.
 */
import { ENUM_LABELS, NEIGHBORHOODS } from '../../constants'
import { formatNumber, formatPct, formatUsd, formatYear, prettyFeature } from '../../format'

/** "NAmes" → "North Ames (NAmes)"; unknown codes pass through unchanged. */
function neighborhoodLabel(code) {
  const match = NEIGHBORHOODS.find((n) => n.value === code)
  return match ? `${match.label} (${match.value})` : code
}

/** [label, value] row with empty values dropped — the print facts idiom. */
function FactList({ rows }) {
  const visible = rows.filter(([, value]) => value !== null && value !== undefined && value !== '')
  if (visible.length === 0) return null
  return (
    <dl className="print-facts">
      {visible.map(([label, value]) => (
        <div className="print-fact" key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const finite = (value) => (Number.isFinite(Number(value)) ? Number(value) : null)
const sqft = (value) => (finite(value) === null ? null : `${formatNumber(value, 0)} sq ft`)
const plain = (value) => (finite(value) === null ? null : formatNumber(value, 0))

function subjectRows(payload) {
  const baths = finite(payload?.full_bath)
  const halfBaths = finite(payload?.half_bath) ?? 0
  return [
    ['Neighborhood', payload?.neighborhood ? neighborhoodLabel(payload.neighborhood) : null],
    ['House style', ENUM_LABELS.house_style[payload?.house_style] ?? payload?.house_style ?? null],
    ['Living area', sqft(payload?.gr_liv_area)],
    ['Lot area', sqft(payload?.lot_area)],
    ['Bedrooms', plain(payload?.bedrooms)],
    [
      'Baths (above grade)',
      baths === null ? null : formatNumber(baths + 0.5 * halfBaths, 1),
    ],
    ['Overall quality', plain(payload?.overall_qual)],
    ['Overall condition', plain(payload?.overall_cond)],
    ['Garage', finite(payload?.garage_cars) === null ? null : `${formatNumber(payload.garage_cars, 0)} cars`],
    ['Year built', finite(payload?.year_built) === null ? null : formatYear(payload.year_built)],
  ]
}

export default function PrintReport({ result, payload, compsData, coverage, mae, provenance, shareUrl }) {
  const price = finite(result?.estimated_price)
  if (price === null) return null

  const low = finite(result?.price_range?.low)
  const high = finite(result?.price_range?.high)
  const cov = finite(coverage)
  const maeValue = finite(mae)

  const prob = finite(result?.sale_probability?.probability)
  const thr = finite(result?.sale_probability?.threshold)
  const sells = result?.sale_probability?.sells_within_30_days === true

  const confidence = result?.confidence
  const confidenceReasons = Array.isArray(confidence?.reasons)
    ? confidence.reasons.filter((reason) => typeof reason === 'string' && reason.trim())
    : []
  const reducedConfidence = confidence?.level === 'reduced' && confidenceReasons.length > 0

  const position = result?.market_position
  const positionRows = position
    ? [
        ['This estimate', finite(position.subject_price_per_sqft) === null ? null : `$${formatNumber(position.subject_price_per_sqft)}/sqft`],
        ['Neighborhood median', finite(position.neighborhood_median_price_per_sqft) === null ? null : `$${formatNumber(position.neighborhood_median_price_per_sqft)}/sqft`],
        ['Micro-market median', finite(position.cluster_median_price_per_sqft) === null ? null : `$${formatNumber(position.cluster_median_price_per_sqft)}/sqft`],
      ]
    : []
  const vsPct = finite(position?.vs_neighborhood_pct)
  const microLabel = result?.micro_market?.label
  const microFallback = result?.micro_market?.fallback === true

  const factors = (Array.isArray(result?.top_price_factors) ? result.top_price_factors : []).filter(
    (factor) =>
      factor &&
      Number.isFinite(Number(factor.magnitude)) &&
      (factor.impact === 'positive' || factor.impact === 'negative'),
  )

  const comps = Array.isArray(compsData?.comps) ? compsData.comps : []
  const percentile = finite(compsData?.percentile)
  const clusterScope = compsData?.match_scope === 'cluster'

  return (
    <div className="print-report" aria-hidden="true">
      <header className="print-head">
        <span className="print-brand">PropPulse — property valuation report</span>
        {Array.isArray(provenance) && provenance.length > 0 && (
          <span className="print-meta">{provenance.join(' · ')}</span>
        )}
      </header>

      <section className="print-section">
        <h2 className="print-title">Subject property</h2>
        <FactList rows={subjectRows(payload)} />
      </section>

      <section className="print-section">
        <h2 className="print-title">The estimate</h2>
        <p className="print-price">{formatUsd(price)}</p>
        {low !== null && high !== null && (
          <p className="print-range">
            ~80% range {formatUsd(low)} – {formatUsd(high)}
          </p>
        )}
        <p className="print-note">
          ~80% range from validation residual quantiles — asymmetric around the estimate, not a
          confidence interval.
          {cov !== null && ` Measured coverage ${formatPct(cov)} on the sealed 2010 test set.`}
        </p>
        {reducedConfidence && (
          <p className="print-note">
            Reduced confidence: {confidenceReasons.join(' ')}
          </p>
        )}
        {!reducedConfidence && confidence?.level === 'typical' && maeValue !== null && (
          <p className="print-note">Typical miss on sealed-test homes: {formatUsd(maeValue)}.</p>
        )}
      </section>

      {prob !== null && (
        <section className="print-section">
          <h2 className="print-title">
            30-day sale probability <span className="print-badge">Simulated target</span>
          </h2>
          <p className="print-line">
            {formatPct(prob)} —{' '}
            {sells
              ? 'the classifier leans toward a sale within 30 days'
              : 'the classifier leans against a sale within 30 days'}
            {thr !== null && ` (operating threshold ${formatPct(thr)})`}.
          </p>
        </section>
      )}

      {(positionRows.some(([, value]) => value !== null) || microLabel) && (
        <section className="print-section">
          <h2 className="print-title">Market position</h2>
          {microLabel && (
            <p className="print-line">
              Micro-market: {microLabel}
              {microFallback &&
                ' — the neighborhood sits between clusters, so these are the nearest cluster’s stats.'}
            </p>
          )}
          <FactList rows={positionRows} />
          {vsPct !== null && (
            <p className="print-line">
              {vsPct === 0
                ? 'In line with the neighborhood median ($/sqft).'
                : `${vsPct > 0 ? '+' : '−'}${formatNumber(Math.abs(vsPct))}% ${vsPct > 0 ? 'above' : 'below'} the neighborhood median ($/sqft).`}
            </p>
          )}
          <p className="print-note">
            Position vs the training-sale median — not an over- or underpricing verdict.
          </p>
        </section>
      )}

      {factors.length > 0 && (
        <section className="print-section">
          <h2 className="print-title">Why this value — top factors</h2>
          <table className="print-table">
            <tbody>
              {factors.map((factor) => {
                const positive = factor.impact === 'positive'
                return (
                  <tr key={factor.feature}>
                    <td>{prettyFeature(factor.feature)}</td>
                    <td>pushes the estimate {positive ? 'up' : 'down'}</td>
                    <td className="num">
                      {positive ? '+' : '−'} {formatPct(Math.abs(Number(factor.magnitude)), 1)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="print-note">
            Share of total factor influence for this estimate — relative, not dollars.
          </p>
        </section>
      )}

      {comps.length > 0 && (
        <section className="print-section">
          <h2 className="print-title">Comparable sales</h2>
          <p className="print-line">
            {comps.length} similar sales in{' '}
            {clusterScope
              ? 'this micro-market (widened — the neighborhood had fewer than 5 training sales)'
              : neighborhoodLabel(payload?.neighborhood)}
            , ranked by similarity.
          </p>
          <table className="print-table">
            <thead>
              <tr>
                <th scope="col" className="num">Price</th>
                <th scope="col" className="num">$/sqft</th>
                <th scope="col" className="num">Sq ft</th>
                <th scope="col" className="num">Qual</th>
                <th scope="col" className="num">Built</th>
                <th scope="col">Beds/Baths</th>
                <th scope="col">Sold</th>
              </tr>
            </thead>
            <tbody>
              {comps.map((comp, index) => (
                <tr key={[comp.sale_price, comp.sold, comp.gr_liv_area, comp.year_built, index].join('|')}>
                  <td className="num">{formatUsd(comp.sale_price)}</td>
                  <td className="num">
                    {finite(comp.price_per_sqft) === null ? '—' : `$${formatNumber(comp.price_per_sqft)}`}
                  </td>
                  <td className="num">{plain(comp.gr_liv_area) ?? '—'}</td>
                  <td className="num">{comp.overall_qual ?? '—'}</td>
                  <td className="num">{comp.year_built ?? '—'}</td>
                  <td>
                    {comp.bedrooms ?? '—'} / {comp.baths ?? '—'}
                  </td>
                  <td>{comp.sold ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {percentile !== null && (
            <p className="print-line">
              Priced above {formatNumber(percentile)}% of comparable training sales.
            </p>
          )}
          {compsData?.calendar_clamped === true && (
            <p className="print-note">
              Sale date beyond the 2006–2008 training window — matched at the window boundary.
            </p>
          )}
          {compsData?.note && <p className="print-note">{compsData.note}</p>}
        </section>
      )}

      <footer className="print-footnotes">
        <h2 className="print-title">Notes &amp; caveats</h2>
        <ul>
          <li>
            The 30-day sale-speed target is simulated (a seeded days-on-market simulation) — the
            probability measures consistency with that simulation, not a real-world listing
            forecast.
          </li>
          <li>
            The estimate and all market context come from 2006–2008 training sales in Ames, IA —
            read the valuation as “as if sold within the training window”; the models learn
            nothing about post-2008 market levels, and this is not an appraisal.
          </li>
        </ul>
        {shareUrl && <p className="print-source">Source: {shareUrl}</p>}
      </footer>
    </div>
  )
}
