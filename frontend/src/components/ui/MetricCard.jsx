/**
 * MetricCard — one .metric vocabulary item as a component (DS 2.0):
 * value-first (the dominant page pattern), label under, with optional trend
 * and context slots.
 *
 *   <MetricCard label="Median sale price" value="$181k" context="n = 1,460 sales" />
 *   <MetricCard
 *     label="PSI"
 *     value="0.11"
 *     tone="warn"
 *     trend={{ direction: 'up', label: '+0.03', tone: 'bad' }}
 *     context="vs the previous 30 days"
 *   />
 *
 * `tone` ('warn' | 'bad') recolors the value through the existing
 * .metric-value--warn/--bad modifiers. `trend` takes a node, or the
 * { direction: 'up' | 'down' | 'flat', label, tone: 'good' | 'bad' } object
 * — rendered as a mono arrow + figure (arrow carries direction, so tone is
 * never colour-only). `context` fills the .metric-hint slot.
 */
import { isValidElement } from 'react'

const DIRECTION_ARROW = { up: '↑', down: '↓', flat: '→' }

function MetricTrend({ trend }) {
  if (isValidElement(trend) || typeof trend !== 'object' || trend === null) {
    return <span className="ui-metric-trend">{trend}</span>
  }
  const { direction = 'flat', label, tone } = trend
  const arrow = DIRECTION_ARROW[direction] ?? DIRECTION_ARROW.flat
  const classes = ['ui-metric-trend', tone ? `ui-metric-trend--${tone}` : null]
    .filter(Boolean)
    .join(' ')
  return (
    <span className={classes}>
      <span aria-hidden="true">{arrow}</span>
      <span className="visually-hidden">{direction}</span>
      <span>{label}</span>
    </span>
  )
}

export default function MetricCard({ label, value, tone, trend, context, className }) {
  const classes = ['metric', 'ui-metric', className].filter(Boolean).join(' ')
  const valueClass = ['metric-value', tone ? `metric-value--${tone}` : null]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={classes}>
      <span className={valueClass}>{value}</span>
      <span className="metric-label">{label}</span>
      {trend != null && <MetricTrend trend={trend} />}
      {context != null && <span className="metric-hint">{context}</span>}
    </div>
  )
}
