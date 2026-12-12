import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { ExternalAnchor } from '../components/ExternalAnchor'
import { safeExternalUrl } from '../lib/externalLinks'
import { claimNames, parseCandidates, parseClaims, parsePreview, sourceNames, type Claim, type Preview } from './briefing'
import { projectChoiceUrls, projectRequest, ProjectRequestError, projectWrite, type ProjectHomeEntry } from './projectChoices'
import type { Portfolio } from './types'
import { useProjectSnapshot } from './useProjectSnapshot'

type View =
  | { phase: 'choose' | 'mode'; preview?: never }
  | { phase: 'previewing'; preview?: Preview }
  | { phase: 'ready' | 'generating' | 'spent'; preview: Preview }
  | { phase: 'done'; preview: Preview; claims: Claim[] }

type Props = { project: ProjectHomeEntry; mode: Portfolio['mode']; close: () => void; reload: () => void }

function cancel(url: string, mode: Portfolio['mode'], token: string) {
  // Closing must not depend on the backend still being reachable.
  void projectRequest(url + '/cancel', new AbortController().signal, mode, projectWrite('POST', { token })).catch(() => {})
}

export default function ProjectBriefing({ project, mode, close, reload }: Props) {
  const url = projectChoiceUrls(project.id).briefing
  const candidates = useProjectSnapshot(url + '/sources', mode, parseCandidates)
  const [keys, setKeys] = useState<string[]>([])
  const [view, setView] = useState<View>({ phase: 'choose' })
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const operation = useRef<AbortController | null>(null)
  const token = useRef<string | null>(null)
  const title = useId()
  const { phase, preview } = view
  const busy = phase === 'generating' || phase === 'previewing'
  const modeChanged = phase === 'mode' || candidates.problem === 'mode'

  useLayoutEffect(() => {
    const panel = dialog.current!
    panel.showModal()
    return () => {
      operation.current?.abort()
      if (token.current) cancel(url, mode, token.current)
      panel.close()
    }
  }, [url, mode])

  useLayoutEffect(() => {
    if (phase === 'ready' || phase === 'done' || phase === 'choose') heading.current?.focus()
  }, [phase])

  useEffect(() => {
    if (phase !== 'ready') return
    const timer = window.setTimeout(() => {
      if (operation.current) return
      token.current = null
      setView({ phase: 'spent', preview })
      setError('This preview expired. Preview again before generating.')
    }, 300_000)
    return () => window.clearTimeout(timer)
  }, [phase, preview])

  function choose() {
    if (token.current) cancel(url, mode, token.current)
    token.current = null
    setView({ phase: 'choose' })
    setError('')
  }

  async function run() {
    if (operation.current || !keys.length) return
    const generating = phase === 'ready'
    const controller = new AbortController()
    operation.current = controller
    setError('')
    setView(generating ? { phase: 'generating', preview } : { phase: 'previewing', preview })
    try {
      const response = await projectRequest(url + (generating ? '/generate' : '/preview'), controller.signal,
        mode, projectWrite('POST', generating ? { token: preview.token } : { keys }), generating ? 180_000 : 60_000)
      const value: unknown = await response.json()
      if (controller.signal.aborted) return
      if (generating) {
        token.current = null
        setView({ phase: 'done', preview, claims: parseClaims(value, preview) })
      } else {
        const next = parsePreview(value, keys.length)
        token.current = next.token
        setView({ phase: 'ready', preview: next })
      }
    } catch (failure) {
      if (controller.signal.aborted) return
      const status = failure instanceof ProjectRequestError ? failure.status : null
      if (token.current && !status) cancel(url, mode, token.current)
      token.current = null
      if (status === 412) {
        setView({ phase: 'mode' })
        return
      }
      setView(preview ? { phase: 'spent', preview } : { phase: 'choose' })
      setError(status === 409 ? (generating ? 'The preview changed or expired. Preview again.' : 'Sources changed. Reload sources.') :
        generating ? 'Could not generate a briefing. Check the connection and preview again.' :
          'Could not preview these sources. Check the connection or reload sources.')
    } finally {
      operation.current = null
    }
  }

  function dismiss() {
    dialog.current?.close()
    close()
  }

  const sources = candidates.snapshot
  return createPortal(<dialog className="portfolio-management projects-brief" aria-labelledby={title}
    ref={dialog} onCancel={event => { event.preventDefault(); dismiss() }}>
    <div className="portfolio-management-header projects-actions">
      <button type="button" onClick={dismiss}>{busy || phase === 'ready' ? 'Cancel' : 'Close'}</button>
      <h2 id={title}>Brief me · {project.name}</h2>
    </div>
    <div className="portfolio-management-body">
      {modeChanged ? <>
        <p role="alert">The Portfolio mode changed.</p>
        <button onClick={reload}>Reload projects</button>
      </> : <>
        {candidates.pending && <p role="status">Loading sources…</p>}
        {candidates.problem && <p role="alert">Could not load sources. Check the connection.</p>}
        {sources && !sources.length && <p>No sources available for this project.</p>}
        {sources && sources.length > 0 && !preview && <>
          <h3 tabIndex={-1} ref={heading}>Choose 1 to 6 sources</h3>
          <p>{mode === 'production'
            ? 'Preview contacts GitHub or Notion only for selected issues or saved Notion notes. Other sources stay local until you generate.'
            : 'Preview and generation use sample data in this mode.'}</p>
          <fieldset disabled={busy}>
            <legend aria-live="polite">{keys.length} selected</legend>
            {sources.map(({ key, title, kind, remote, location }) => <label key={key}>
              <input type="checkbox" checked={keys.includes(key)} disabled={keys.length >= 6 && !keys.includes(key)}
                onChange={event => setKeys(event.currentTarget.checked ? [...keys, key] : keys.filter(k => k !== key))} />
              <span>{sourceNames[kind]} · {title}{remote && mode === 'production' && ' (remote read)'}
                {location && <small style={{ display: 'block', overflowWrap: 'anywhere' }}>{location}</small>}
              </span>
            </label>)}
          </fieldset>
        </>}
        {preview && <>
          <h3 tabIndex={-1} ref={heading}>{phase === 'done' ? 'Temporary briefing' : 'Preview'}</h3>
          <p>{preview.model.display_name} ({preview.model.model_id}) · {preview.model.provider}</p>
          {phase === 'done' ? <>
            <p>Closing this dialog clears the briefing.</p>
            <ul className="projects-list">{view.claims.map(({ kind, text, citations }, index) =>
              <li key={index}><strong>{claimNames[kind]}</strong> {text}
                <div className="projects-actions">{citations.map((id, i) => <button key={i} aria-label={`Show evidence ${id}`}
                  onClick={() => document.getElementById(`${title}-${id}`)?.focus()}>{id}</button>)}</div>
              </li>)}</ul>
          </> : !preview.model.available ? <p role="alert">{preview.model.reason || 'Model unavailable.'}</p> :
            phase === 'ready' && <p>{mode === 'production' ? 'Generate sends these titles and excerpts to the displayed model.' :
              'Generate uses a sample response.'} This preview expires in five minutes.</p>}
          {preview.sources.map(source => <section key={source.id}>
            <h4 id={`${title}-${source.id}`} tabIndex={-1}>{source.id} · {source.kind} · {source.title}</h4>
            {safeExternalUrl(source.url) && <ExternalAnchor href={source.url!} target="_blank" rel="noreferrer">Open source</ExternalAnchor>}
            <pre>{source.excerpt}</pre>
          </section>)}
        </>}
        {busy && <p role="status">{phase === 'generating' ? 'Generating briefing…' : 'Preparing preview…'}</p>}
        {error && <p role="alert">{error}</p>}
        {!busy && <div className="projects-actions">
          {phase === 'ready' && <button disabled={!preview.model.available} onClick={run}>Generate</button>}
          {(phase === 'choose' || phase === 'spent') && !!sources?.length &&
            <button disabled={!keys.length} onClick={run}>{preview ? 'Preview again' : 'Preview'}</button>}
          {preview && <button onClick={choose}>Change sources</button>}
          {(!preview || phase === 'spent') && !candidates.pending && <button onClick={() => {
            choose()
            setKeys([])
            candidates.reload()
          }}>Reload sources</button>}
        </div>}
      </>}
    </div>
  </dialog>, document.querySelector('.portfolio') ?? document.body)
}
