import { useState } from 'react'

import { ExternalAnchor } from '../components/ExternalAnchor'
import type { ProjectReference } from './projectChoices'

export function ReferenceAction({ reference, onPin, onRepair, actionId }: {
  reference: ProjectReference
  onPin: (id: string) => void
  onRepair?: () => void
  actionId?: string
}) {
  const { source, title, url, available } = reference
  const [copy, setCopy] = useState<'copied' | 'unavailable' | null>(null)

  if (!available) return <>
    <span>{title} <small>Source unavailable</small></span>
    {onRepair && <button id={actionId} type="button" onClick={onRepair}>Repair source</button>}
  </>
  if (url) return <ExternalAnchor href={url} target="_blank" rel="noreferrer">{title}</ExternalAnchor>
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
