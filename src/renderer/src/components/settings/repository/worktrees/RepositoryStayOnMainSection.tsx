import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'

export function RepositoryStayOnMainSection({
  repo,
  updateRepo,
  forceVisible = false
}: {
  repo: Repo
  updateRepo: (repoId: string, updates: { stayOnMain: boolean }) => void | Promise<boolean>
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const title = t('components.RepositoryStayOnMainSection.title', 'Stay on main')
  const description = t(
    'components.RepositoryStayOnMainSection.description',
    'Keep every thread on the main checkout. Orca will not create workspaces or branches for this project; Git status, diffs and commits keep working.'
  )
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={searchKeywords(
        [
          repo.displayName,
          ['components.RepositoryStayOnMainSection.keywordWorktree', 'worktree'],
          ['components.RepositoryStayOnMainSection.keywordBranch', 'branch'],
          ['components.RepositoryStayOnMainSection.keywordMain', 'main']
        ],
        t
      )}
      className="space-y-2 py-3"
      forceVisible={forceVisible}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={repo.stayOnMain === true}
        disabled={saving}
        onChange={(next) => {
          setSaveFailed(false)
          setSaving(true)
          void Promise.resolve(updateRepo(repo.id, { stayOnMain: next }))
            .then((saved) => setSaveFailed(saved === false))
            .catch(() => setSaveFailed(true))
            .finally(() => setSaving(false))
        }}
      />
      {saveFailed ? (
        <p role="alert" className="text-xs text-destructive">
          {t('components.RepositoryStayOnMainSection.saveFailed', 'Could not save. Try again.')}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
