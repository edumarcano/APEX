import { useState } from 'react'

import { ExternalAnchor } from '../components/ExternalAnchor'
import { IssueAction } from './IssueAction'
import { ProjectFileAction } from './ProjectFileAction'
import type { ProjectReference } from './projectChoices'
import type { Portfolio } from './types'

export function ReferenceAction({ reference, mode, blocked, onPin, onRepair, onRelink, actionId }: {
  reference: ProjectReference
  mode: Portfolio['mode']
  blocked?: boolean
  onPin: (id: string) => void
  onRepair?: () => void
  onRelink?: () => void
  actionId?: string
}) {
  const { source, title, url, available } = reference
  const [copy, setCopy] = useState<'copied' | 'unavailable' | null>(null)

  if (source.kind === 'local_file') return <ProjectFileAction
    source={source} scope={{ mode, projectId: reference.project_id }} referenceId={reference.id}
    blocked={blocked} actionId={actionId} onRelink={onRelink} />

  if (!available) return <>
    <span>{title} <small>Source unavailable</small></span>
    {onRepair && <button id={actionId} type="button" onClick={onRepair}>Repair source</button>}
  </>
  if (url) return <>
    <ExternalAnchor href={url} target="_blank" rel="noreferrer">{title}</ExternalAnchor>
    {source.kind === 'github' && reference.repository && <IssueAction title={title} blocked={blocked}
      source={{ mode, projectId: reference.project_id, itemId: source.item_id, repository: reference.repository, url }} />}
  </>
  if (source.kind === 'pin') return <button id={actionId} type="button" onClick={() => onPin(source.pin_id)}>{title}</button>
  if (source.kind !== 'link') return <span>{title}</span>

  async function copyLocator(locator: string) {
    try {
      await navigator.clipboard.writeText(locator)
      setCopy('copied')
    } catch {
      setCopy('unavailable')
    }
  }

  return <>
    <span>{title}</span>
    <button type="button" onClick={() => void copyLocator(source.locator)}>Copy locator</button>
    {copy === 'unavailable' && <label>Copy the thread locator manually
      <input readOnly value={source.locator} onFocus={(event) => event.currentTarget.select()} />
    </label>}
    {copy === 'copied' && <span role="status">Copied</span>}
  </>
}
