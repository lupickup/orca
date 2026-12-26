import { humanizeBranchSlug } from '../../../shared/source-control/ai/naming/branch-name-from-work'
import type { Repo } from '../../../shared/repository/repo-types'
import { getCommitMessageModelDiscoveryHostKey } from '../../../shared/source-control/ai/generation/commit-message-host-key'
import { prepareGenerationTarget } from './first-work-generation-target'
import type { FirstWorkBranchRenameDeps } from './first-work-branch-rename'
import {
  failedGenerationVerdict,
  unpreparedTargetVerdict,
  resolveFirstWorkContext,
  type FirstWorkContextSource,
  type FirstWorkVerdictBuilders
} from './first-work-rename-verdicts'
import type { FirstWorkAttempt, FirstWorkRenameVerdict } from './first-work-rename-attempts'
import { WORKSPACE_NAME_ENVIRONMENT_FAILED_HEADLINE } from '../../../shared/worktree/branch-auto-rename-failure-headlines'

export type WorkspaceTitleTarget = {
  cwd: string
  repo: Repo | null
  hostKey: ReturnType<typeof getCommitMessageModelDiscoveryHostKey>
}

/** Names a workspace by title only: folder workspaces, and Git worktrees whose branch cannot be renamed. */
export async function runWorkspaceTitleAutoRename(
  worktreeId: string,
  source: FirstWorkContextSource,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt,
  verdicts: FirstWorkVerdictBuilders,
  titleTarget?: WorkspaceTitleTarget
): Promise<FirstWorkRenameVerdict> {
  const { stop, defer, failed } = verdicts
  if (deps.isFolderWorkspaceWslMoveBlocked?.(worktreeId) === true) {
    return defer('project-moving', 'a WSL move is taking the workspace')
  }
  if (deps.canAutoNameDisplay?.(worktreeId) !== true) {
    return stop('already-named', 'workspace name is not automatic', true)
  }
  const cwd = titleTarget?.cwd ?? deps.getFolderWorkspacePath?.(worktreeId)
  if (!cwd) {
    return stop('unavailable', 'workspace path unavailable')
  }

  const originalDisplayName = deps.getCurrentDisplayName(worktreeId)
  const settings = deps.getSettings()
  const {
    generateBranchNameFromContext,
    resolveCommitMessageSettings: resolveTextGenerationParams
  } = await import('../../text-generation/commit-message-text-generation')
  const resolvedParams = resolveTextGenerationParams(
    settings,
    titleTarget?.hostKey ?? 'local',
    'branchName',
    titleTarget?.repo ?? null,
    attempt.workspaceAgent
  )
  if (!resolvedParams.ok) {
    deps.setRenameError(worktreeId, resolvedParams.error)
    return failed(`no generation agent: ${resolvedParams.error}`, true)
  }
  const resolved = await resolveFirstWorkContext(source, attempt)
  if (resolved.kind === 'outcome') {
    return { outcome: resolved.outcome, settles: false }
  }
  const prepared = await prepareGenerationTarget(
    { worktreeId, cwd },
    resolvedParams.params.agentId,
    deps
  )
  if (prepared.kind !== 'ready') {
    return unpreparedTargetVerdict(
      prepared,
      worktreeId,
      WORKSPACE_NAME_ENVIRONMENT_FAILED_HEADLINE,
      deps,
      verdicts
    )
  }
  const { target } = prepared

  // Target preparation awaits; a replaced workspace must not launch generation.
  attempt.assertIncarnation()
  const generated = await generateBranchNameFromContext(
    resolved.context,
    resolvedParams.params,
    target
  )
  // Generation may outlive a manual rename or workspace removal.
  if (
    deps.canAutoNameDisplay?.(worktreeId) !== true ||
    deps.getCurrentDisplayName(worktreeId) !== originalDisplayName
  ) {
    return stop('already-named', 'workspace name changed during generation', true)
  }
  if (deps.isFolderWorkspaceWslMoveBlocked?.(worktreeId) === true) {
    return defer('project-moving', 'a WSL move started during generation')
  }
  if (!generated.success) {
    return failedGenerationVerdict(worktreeId, generated, deps, verdicts)
  }
  if (!deps.getSettings().autoRenameBranchFromWork) {
    return {
      ...stop('setting-off', 'auto-rename was turned off during generation'),
      settles: false
    }
  }

  const newDisplayName = humanizeBranchSlug(generated.slug)
  deps.setDisplayName(worktreeId, newDisplayName)
  deps.setRenameError(worktreeId, null)
  deps.onRenamed(worktreeId)
  console.info(`[auto-branch-rename] renamed workspace title -> "${newDisplayName}"`)
  return { outcome: { kind: 'renamed' }, settles: true }
}

/** A branch we must keep can still leave a placeholder display name that a first prompt replaces. */
export async function titleOnlyFallback(
  worktreeId: string,
  source: FirstWorkContextSource,
  deps: FirstWorkBranchRenameDeps,
  attempt: FirstWorkAttempt,
  verdicts: FirstWorkVerdictBuilders,
  cwd: string,
  repo: Repo,
  keptVerdict: () => FirstWorkRenameVerdict
): Promise<FirstWorkRenameVerdict> {
  if (deps.canAutoNameDisplay?.(worktreeId) !== true) {
    return keptVerdict()
  }
  return runWorkspaceTitleAutoRename(worktreeId, source, deps, attempt, verdicts, {
    cwd,
    repo,
    hostKey: getCommitMessageModelDiscoveryHostKey(null)
  })
}
