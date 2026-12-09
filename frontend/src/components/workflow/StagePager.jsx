/**
 * StagePager — the reference `_pager.html` pattern at the foot of every
 * /workflow/* stage: hairline top border, "← Stage NN" prev link on the left
 * (empty span on the first stage), "Stage NN →" next link on the right
 * (omitted on the last). Chains all 12 stages in WORKFLOW_STAGES order and
 * preserves the active `?dataset=` param in both links.
 *
 * The sidebar owns step navigation; this pager is the linear prev/next
 * companion at the page foot. Gating stays server-truth in WorkflowShell (a
 * locked target renders its designed locked state when visited), but the
 * pager no longer walks blind into it: when the shell's stepper view-model
 * flags the prev/next stage as locked, the link carries a lock glyph + a
 * "Locked" tag, dims to the disabled read, and its aria-label names the
 * unblock condition. The link stays navigable — the locked state is a
 * designed page worth seeing, never a dead end.
 */
import { Link } from 'react-router'
import { WORKFLOW_STAGES, stageHref } from '../../pages/workflow/stages'
import { IconLock } from '../../pages/workflow/icons'

/** One pager direction (prev/next). `lock` is the gate's unlock reason when
    the target stage is locked, null otherwise. */
function PagerLink({ stage, datasetId, lock, dir }) {
  const locked = Boolean(lock)
  return (
    <Link
      className={`pager-link${dir === 'next' ? ' pager-next' : ''}${locked ? ' pager-link--locked' : ''}`}
      rel={dir}
      to={stageHref(stage.slug, datasetId)}
      aria-label={
        locked ? `Stage ${stage.num}: ${stage.title} — locked. ${lock}` : undefined
      }
    >
      <span className="pager-dir">
        {dir === 'prev' ? `← Stage ${stage.num}` : `Stage ${stage.num} →`}
        {locked && (
          <span className="pager-locktag">
            <IconLock size={10} />
            Locked
          </span>
        )}
      </span>
      <span className="pager-label">{stage.title}</span>
    </Link>
  )
}

/**
 * @param {Object} props
 * @param {string} props.currentSlug - slug of the open stage
 * @param {string} props.datasetId - active dataset, carried in both links
 * @param {Array} [props.stages] - the shell's stepper view-model ({slug,
 *   status, lockMessage}) so locked targets render their lock marker; when
 *   omitted the pager falls back to the plain unlocked read
 */
export default function StagePager({ currentSlug, datasetId, stages }) {
  const index = WORKFLOW_STAGES.findIndex((stage) => stage.slug === currentSlug)
  if (index === -1) return null
  const prev = WORKFLOW_STAGES[index - 1] ?? null
  const next = WORKFLOW_STAGES[index + 1] ?? null

  const lockFor = (slug) => {
    const item = stages?.find((entry) => entry.slug === slug)
    return item?.status === 'locked' ? (item.lockMessage ?? 'Locked') : null
  }

  return (
    <nav className="stage-pager" aria-label="Workflow stages">
      {prev ? (
        <PagerLink stage={prev} datasetId={datasetId} lock={lockFor(prev.slug)} dir="prev" />
      ) : (
        <span aria-hidden="true" />
      )}
      {next && (
        <PagerLink stage={next} datasetId={datasetId} lock={lockFor(next.slug)} dir="next" />
      )}
    </nav>
  )
}
