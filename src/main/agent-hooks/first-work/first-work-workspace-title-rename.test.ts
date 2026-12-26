import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  maybeAutoRenameBranchOnFirstWork,
  resetFirstWorkBranchRenameState,
  type FirstWorkBranchRenameDeps
} from './first-work-branch-rename'
import { firstWorkRenameDeps } from './first-work-rename-runtime'

vi.mock('../../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'claude' } }),
  generateBranchNameFromContext: async () => ({
    success: true,
    rawOutput: 'fix login redirect',
    slug: 'fix-login-redirect'
  })
}))
vi.mock('./first-work-generation-target', () => ({
  stoppedGenerationDistro: async () => null,
  prepareGenerationTarget: async () => ({ kind: 'ready', target: {} })
}))

beforeEach(() => {
  resetFirstWorkBranchRenameState()
})

function folderDeps(canAutoNameDisplay: boolean) {
  const names: string[] = []
  const deps: FirstWorkBranchRenameDeps = {
    readIncarnation: () => 'incarnation-1',
    getSettings: () => ({ autoRenameBranchFromWork: true, branchPrefix: 'none' }),
    getRepo: () => undefined,
    getAgentEnvResolvers: () => undefined,
    getGenerationRuntime: () => ({ kind: 'host' }),
    getCurrentDisplayName: () => 'Docs workspace',
    getFolderWorkspacePath: () => '/tmp/docs',
    canAutoNameDisplay: () => canAutoNameDisplay,
    canRenameOrcaCreatedBranch: () => false,
    setDisplayName: (_id: string, name: string) => names.push(name),
    setRenameError: () => {},
    resolveWorktreeIdForTab: () => undefined,
    onRenamed: () => {},
    getTaskFolder: () => undefined,
    setTaskFolderMembers: () => {}
  }
  const rename = () =>
    maybeAutoRenameBranchOnFirstWork(
      {
        paneKey: '',
        worktreeId: 'folder:abc',
        tabId: undefined,
        state: 'working',
        prompt: 'fix the login redirect',
        assistantMessage: undefined,
        isReplay: false,
        agentType: undefined
      },
      deps
    )
  return { names, rename }
}

describe('first-work workspace title rename', () => {
  it('names a folder workspace whose name is still the placeholder', async () => {
    const { names, rename } = folderDeps(true)
    await rename()
    expect(names).toEqual(['Fix login redirect'])
  })

  it('never overwrites an explicit folder workspace name', async () => {
    const { names, rename } = folderDeps(false)
    await rename()
    expect(names).toEqual([])
  })
})

describe('canAutoNameDisplay', () => {
  const worktreeId = 'repo-a::/tmp/repo-a/wt'
  const depsFor = (meta: Record<string, unknown> | undefined) =>
    firstWorkRenameDeps(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the meta getters are read by canAutoNameDisplay.
      { getWorktreeMeta: () => meta, getWorktreeMetaForHost: () => meta } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime is unused by canAutoNameDisplay.
      {} as never
    ).canAutoNameDisplay!

  it('accepts an Orca-created worktree that still has its creature name', () => {
    expect(depsFor({ orcaCreationSource: 'ui', displayName: 'nautilus' })(worktreeId)).toBe(true)
  })

  it.each([
    [
      'a pinned (manual or CLI --display-name) name',
      { displayName: 'nautilus', displayNameIsPinned: true }
    ],
    ['a custom name', { displayName: 'Payments refactor' }],
    [
      'a legacy CLI-created label',
      { displayName: 'nautilus', cliProvenance: { kind: 'created-by-cli' } }
    ]
  ])('rejects %s', (_label, extra) => {
    expect(depsFor({ orcaCreationSource: 'ui', ...extra })(worktreeId)).toBe(false)
  })

  it('rejects worktrees Orca did not create', () => {
    expect(depsFor({ displayName: 'nautilus' })(worktreeId)).toBe(false)
  })
})
