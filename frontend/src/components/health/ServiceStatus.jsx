/**
 * ServiceStatus (SPEC §5.5-1): live liveness from GET /health — status badge
 * and per-champion loaded badges — plus uptime from GET /metrics. The two
 * sources degrade independently: a failed /health blanks only the liveness
 * cells and adds a section alert; a failed /metrics degrades uptime to '—'
 * with an "unavailable" hint. A models_loaded=false response renders the
 * warn banner (degraded), distinct from the network-failure error.
 *
 * Status badges carry a dot + text on the semantic ramp (healthy = success,
 * missing = danger), so state reads at a glance and never by colour alone.
 */
import { formatUptime } from '../../format'
import { ErrorState, MetricsSkeleton } from '../StateView'
import { MetricCard } from '../../components/ui'

function ModelBadge({ loaded }) {
  if (loaded === true) {
    return (
      <span className="badge badge-success">
        <span className="health-badge-dot" aria-hidden="true" />
        Loaded
      </span>
    )
  }
  if (loaded === false) {
    return (
      <span className="badge badge-danger">
        <span className="health-badge-dot" aria-hidden="true" />
        Missing
      </span>
    )
  }
  return '—'
}

export default function ServiceStatus({ health, metrics }) {
  const healthData = health.data
  const metricsData = metrics.data

  // Skeleton only on the true initial load — a 30s poll keeps prior data on
  // screen (SPEC §7.1: never swap loaded content for a skeleton). The band
  // chrome wraps the skeleton so first paint doesn't shift when data lands.
  const initialLoading =
    !healthData && !metricsData && !health.error && !metrics.error && (health.loading || metrics.loading)
  if (initialLoading) {
    return (
      <div className="health-statband health-statband--status">
        <MetricsSkeleton count={4} />
      </div>
    )
  }

  const loaded = (healthData && healthData.models_loaded) || {}
  const degraded = healthData != null && Object.values(loaded).some((value) => value === false)
  const uptimeUnavailable = metrics.error != null && metricsData == null

  return (
    <>
      <div className="health-statband health-statband--status">
        <div className="metrics metrics--auto">
          <MetricCard
            label="API status"
            value={
              healthData ? (
                <span className={`badge ${healthData.status === 'ok' ? 'badge-success' : 'badge-danger'}`}>
                  <span className="health-badge-dot" aria-hidden="true" />
                  {healthData.status || '—'}
                </span>
              ) : (
                '—'
              )
            }
          />
          <MetricCard label="Regression model" value={<ModelBadge loaded={loaded.regression} />} />
          <MetricCard
            label="Classification model"
            value={<ModelBadge loaded={loaded.classification} />}
          />
          <MetricCard
            label="Uptime"
            value={formatUptime(metricsData?.uptime_seconds)}
            context={uptimeUnavailable ? 'unavailable — metrics request failed' : 'per-process'}
          />
        </div>
      </div>

      {degraded && (
        <div className="alert alert-warn health-section-alert" role="alert">
          <span className="alert-title">API degraded</span>
          One or more champion models is not loaded — scoring may fail until the
          process is healthy. The traffic and drift sections below are unaffected.
        </div>
      )}

      {health.error && !healthData && (
        <div className="health-section-alert">
          <ErrorState
            error={health.error}
            onRetry={health.reload}
            title={health.error.isNetworkError ? 'Backend unreachable' : 'Could not load service status'}
          />
        </div>
      )}
    </>
  )
}
