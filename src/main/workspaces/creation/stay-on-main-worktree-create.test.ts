import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { ManagedWorktreeCreation } from '../../runtime/workspaces/creation/managed-worktree-creation'
import { RuntimeWorkspaceArchive } from '../../runtime/workspaces/archive/runtime-workspace-archive'
import { StayOnMainWorktreeCreateError } from './worktree-create-in-flight'

const stayOnMainRepo = {
  id: 'repo-1',
  path: '/work/repo-1',
  displayName: 'repo-1',
  badgeColor: '#000000',
  addedAt: 0,
  kind: 'git',
  stayOnMain: true
} satisfies Repo

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard under test throws before any other collaborator member is read.
const stub = <T>(partial: object): T => partial as T

describe('stay-on-main projects', () => {
  it('refuse managed worktree creation before touching the project', async () => {
    const host = stub<ConstructorParameters<typeof ManagedWorktreeCreation>[0]>({
      requireStore: () => ({}),
      resolveRepo: async () => stayOnMainRepo
    })
    const unused = stub<never>({})
    const creation = new ManagedWorktreeCreation(host, unused, unused, unused, unused)

    await expect(
      creation.create(
        stub<Parameters<ManagedWorktreeCreation['create']>[0]>({
          repoSelector: 'id:repo-1',
          name: 'feature-x'
        })
      )
    ).rejects.toBeInstanceOf(StayOnMainWorktreeCreateError)
  })

  it('refuse to restore an archived checkout', async () => {
    const store = { getRepos: () => [stayOnMainRepo], getRepo: () => stayOnMainRepo }
    const archive = new RuntimeWorkspaceArchive(
      stub<ConstructorParameters<typeof RuntimeWorkspaceArchive>[0]>({ requireStore: () => store })
    )

    await expect(archive.restore('repo-1::/work/repo-1-archived')).rejects.toMatchObject({
      code: 'stay_on_main'
    })
  })
})
