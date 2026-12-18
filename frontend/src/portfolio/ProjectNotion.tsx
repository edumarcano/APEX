import { useLayoutEffect, useState } from 'react'

import { ExternalAnchor } from '../components/ExternalAnchor'
import { isNotionUrl, parseNotion } from './notion'
import { LocalTime } from './PortfolioTime'
import { projectWrite } from './projectChoices'
import type { Portfolio } from './types'
import { useProjectSnapshot } from './useProjectSnapshot'

type Props = {
  url: string
  mode: Portfolio['mode']
  search?: string
  initialAddress?: string
  onAddress?: (address: string) => void
  blocked: boolean
  onBack: () => void
  onKeeping: (active: boolean) => void
  onEditing?: (editing: boolean) => void
  onKept: () => void
  onWriteSettled?: () => void
}

export function ProjectNotion(props: Props) {
  const [opened, setOpened] = useState(false)
  if (props.search !== undefined) return <section className="projects-notion" aria-label="Notion notes">
    <NotionPanel {...props} />
  </section>
  return <details className="projects-notion" onToggle={event => {
    if (event.currentTarget.open) setOpened(true)
  }}>
    <summary>Notion notes</summary>
    {opened && <NotionPanel {...props} />}
  </details>
}

function NotionPanel({ initialAddress, onAddress, url, mode, search, blocked, onBack, onKeeping, onKept, onWriteSettled, onEditing }: Props) {
  const { snapshot, pending, problem, save, reload } = useProjectSnapshot(url, mode, parseNotion)
  const [invalid, setInvalid] = useState(false)
  const disabled = blocked || pending
  const [address, updateAddress] = useState(initialAddress ?? '')
  function setAddress(value: string) {
    updateAddress(value)
    onAddress?.(value)
  }
  const editing = !!address && !!snapshot && !snapshot.source && (!problem || problem === 'invalid')
  useLayoutEffect(() => {
    onEditing?.(editing)
    return () => onEditing?.(false)
  }, [editing, onEditing])

  if (problem && (problem !== 'invalid' || !snapshot)) return <>
    <p role="alert">{problem === 'mode' ? 'The Portfolio mode changed.' :
      problem === 'stale' ? 'The connected page or notes changed. Reload to review them.' :
        'APEX could not confirm the saved Notion notes.'}</p>
    <button type="button" onClick={problem === 'mode' ? onBack : () => reload()}>
      {problem === 'mode' ? 'Reload projects' : 'Reload saved notes'}</button>
  </>
  if (!snapshot) return <p role="status">Loading saved notes…</p>

  const { source, status, configured, notes, last_success_at, truncated } = snapshot
  const query = search?.trim().toLowerCase()
  const matches = notes.map(({ id, title, url, preview, version }, index) => {
    const name = title.trim() || 'Untitled note'
    const label = notes.some(other => other.id !== id && (other.title.trim() || 'Untitled note') === name)
      ? `${name} · Note ${index + 1}` : name
    const excerpt = preview.length > 600 ? preview.slice(0, 600) + '…' : preview
    return { id, label, url, excerpt, version }
  }).filter(({ label, excerpt }) => !query || label.toLowerCase().includes(query) || excerpt.toLowerCase().includes(query))
  const headers = source ? { 'X-APEX-Notion-Generation': source.generation } : undefined
  async function review(id: string, version: string, action: 'keep' | 'dismiss') {
    if (disabled) return
    if (action === 'keep') onKeeping(true)
    const saved = await save(`${url}/notes/${id}/${action}`, projectWrite('POST', { version }), mode, { returnsSnapshot: true, onWriteSettled })
    if (action === 'keep') {
      onKeeping(false)
      if (saved) onKept()
    }
  }

  return <>
    {mode !== 'production' ? <p>Refresh shows sample notes. You do not need to share a page or connect to Notion.</p> :
      <p>Share the parent page with a read-only Notion connection. Refresh reads only its direct child pages.</p>}
    {mode === 'production' && (!configured || status === 'unconfigured') && <p>Set <code>APEX_NOTION_TOKEN</code> in your profile’s <code>.env</code> and restart APEX.</p>}
    {pending && <p role="status">Updating Notion notes…</p>}
    {(invalid || problem === 'invalid') && <p role="alert">{source ? 'APEX could not apply this change.' : 'Enter a Notion page URL.'}</p>}
    {!source ? <form className="projects-actions" onSubmit={event => {
      event.preventDefault()
      const page_url = address.trim()
      if (!isNotionUrl(page_url)) return setInvalid(true)
      setInvalid(false)
      void save(url, projectWrite('PUT', { page_url }), mode, { returnsSnapshot: true, onWriteSettled })
        .then(saved => { if (saved) setAddress('') })
    }}>
      <label>Parent page URL <input name="page" type="url" value={address} onChange={event => setAddress(event.target.value)} required placeholder="https://www.notion.so/…" disabled={disabled} /></label>
      <button type="submit" disabled={disabled}>Connect page</button>
      {editing && <button type="button" disabled={disabled} onClick={() => { setAddress(''); setInvalid(false) }}>Cancel</button>}
    </form> : <>
      <div className="projects-context">
        <ExternalAnchor href={source.url} target="_blank" rel="noreferrer">{source.title || 'Parent page'}</ExternalAnchor>
        <small>Last successful read {last_success_at ? <LocalTime value={last_success_at} /> : 'never'}</small>
      </div>
      <div className="projects-actions">
        <button type="button" disabled={disabled || !configured}
          onClick={() => void save(url + '/refresh', { method: 'POST', headers }, mode, { returnsSnapshot: true, onWriteSettled, deadline: 30_000 })}>
          Refresh notes</button>
        <button type="button" disabled={disabled}
          onClick={() => void save(url, { method: 'DELETE', headers }, mode, { returnsSnapshot: true, onWriteSettled })}>Disconnect</button>
      </div>
      <p>Disconnect clears previews. Saved links stay in references.</p>
      {status === 'offline' && <p role="status">Offline. Only saved previews are available.</p>}
      {mode === 'production' && status === 'denied' && <p role="alert">Access denied. Check page sharing and refresh again.</p>}
      {status === 'limited' && <p role="status">Notion limited the read. Try again later.</p>}
      {status === 'error' && <p role="alert">The read failed. Saved previews may be out of date.</p>}
      {truncated && <p role="status">Only part of the available content is shown.</p>}
      {!notes.length && status === 'ready' && <p>{last_success_at ? 'No notes to review.' : 'Refresh to read notes.'}</p>}
      {notes.length > 0 && !matches.length && <p role="status">No matching pending notes.</p>}
      {matches.length > 0 && <>
        <p>Keep saves a link. Dismissed notes return when their content changes.</p>
        <ul className="projects-list">{matches.map(({ id, label, url: href, excerpt, version }) =>
          <li key={id} className="projects-reference-row">
            <ExternalAnchor href={href} target="_blank" rel="noreferrer">{label}</ExternalAnchor>
            <p>{excerpt}</p>
            <div className="projects-actions" role="group" aria-label={label}>
              <button type="button" disabled={disabled} onClick={() => void review(id, version, 'keep')}>Keep</button>
              <button type="button" disabled={disabled} onClick={() => void review(id, version, 'dismiss')}>Dismiss</button>
            </div>
          </li>)}</ul>
      </>}
    </>}
  </>
}
