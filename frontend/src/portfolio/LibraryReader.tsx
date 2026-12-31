import { ImageViewer } from './ImageViewer'
import { OpenDocument } from './OpenDocument'
import { fileType, fileProblemMessage } from './fileTypes'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpRight, BookOpen } from 'lucide-react'
import { ExternalAnchor } from '../components/ExternalAnchor'
import { DeferredPresentation } from '../components/DeferredPresentation'
import { loadDesktopPlatform } from '../platform'
import type { DesktopFilePreview } from '../platform/contracts'
import { isNativeDesktop } from '../platform/services'
import { ProjectRequestError, type ProjectReference } from './projectChoices'
import type { LibraryPageText, SourceClient } from './workspaceSources'
import './libraryReader.css'

const loadContent = () => import('./ProjectFileContent')

function PageText({ page }: { page: LibraryPageText }) {
  return (
    <>
      {page.blocks.map(([kind, text], index) => {
        if (kind.startsWith('heading_')) return <h3 key={index}>{text}</h3>
        if (kind === 'code') return <pre key={index}>{text}</pre>
        if (kind === 'quote' || kind === 'callout') return <blockquote key={index}>{text}</blockquote>
        if (kind === 'bulleted_list_item' || kind === 'numbered_list_item') {
          if (page.blocks[index - 1]?.[0] === kind) return null
          const List = kind === 'bulleted_list_item' ? 'ul' : 'ol'
          const items = []
          for (let i = index; page.blocks[i]?.[0] === kind; i++)
            items.push(<li key={i}>{page.blocks[i][1]}</li>)
          return <List key={index}>{items}</List>
        }
        return <p key={index}>{text}</p>
      })}
      {!page.blocks.length && (
        <p>
          {page.excerpt ? 'Open the original to see the content on this page.' : 'This page has no text.'}
        </p>
      )}
    </>
  )
}

function problem(error: unknown, local: boolean) {
  if (local) {
    return fileProblemMessage(error) ?? 'Couldn’t read this file. Try again.'
  }
  const status = error instanceof ProjectRequestError ? error.status : 0
  if (status === 403) return 'Notion couldn’t open this page. Check that it’s shared with the integration.'
  if (status === 404) return 'Check the saved Notion link in Projects under Sources.'
  if (status === 429) return 'Notion is busy. Try again in a moment.'
  return 'Notion is unavailable. Check your connection or open the original.'
}

export function LibraryReader({
  api,
  reference,
  revision,
  reload,
}: {
  api: SourceClient
  reference: ProjectReference
  revision: number
  reload: () => void
}) {
  const { source, project_id: projectId, id, title, url } = reference
  const local = source.kind === 'local_file'
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | null>(null)
  const [result, setResult] = useState<LibraryPageText | DesktopFilePreview | string>()
  useEffect(() => () => request.current?.abort(), [])
  function close() {
    request.current?.abort()
    dialog.current?.close()
    setResult(undefined)
  }
  async function read() {
    request.current?.abort()
    const controller = (request.current = new AbortController())
    setResult(undefined)
    if (!dialog.current?.open) dialog.current?.showModal()
    try {
      const value = local
        ? await (
            await loadDesktopPlatform()
          ).previewProjectFile({ projectId, mode: api.mode, referenceId: id, bindingId: source.binding_id })
        : await api.notion(projectId, id, revision, controller.signal)
      if (!controller.signal.aborted) setResult(value)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error === 'stale' || (error instanceof ProjectRequestError && error.status === 409)) {
        close()
        reload()
        return
      }
      setResult(problem(error, local))
    }
  }
  if (local && !isNativeDesktop()) return <p>Use the Windows desktop app to open {source.filename}.</p>
  if (local && fileType(source.filename) === 'external')
    return (
      <OpenDocument
        key={source.binding_id}
        scope={{ projectId, mode: api.mode }}
        source={source}
        referenceId={id}
        onStale={reload}
      />
    )
  const picture = local && fileType(source.filename) === 'image'
  const page = result && typeof result === 'object' && 'blocks' in result ? result : undefined
  return (
    <>
      <button className="open-reader" aria-haspopup="dialog" onClick={() => void read()}>
        <BookOpen />
        {picture ? 'View image' : local ? 'Read document' : 'Read page from Notion'}
      </button>
      <dialog
        className="library-reader"
        ref={dialog}
        aria-label="Document reader"
        onKeyDown={(e) => e.stopPropagation()}
        onCancel={(e) => {
          e.preventDefault()
          e.stopPropagation()
          close()
        }}
      >
        <div className="reader-tools">
          <button onClick={close}>
            <ArrowLeft />
            Library
          </button>
          {picture && <span>{source.filename}</span>}
          {url && (
            <ExternalAnchor href={url} target="_blank" rel="noopener noreferrer">
              Open externally
              <ArrowUpRight />
            </ExternalAnchor>
          )}
        </div>
        {typeof result === 'object' && 'format' in result && result.format === 'image' ? (
          <ImageViewer data={result.text} title={title} />
        ) : (
          <div className="reader-scroll" tabIndex={0} key={typeof result}>
            <article>
              <div className="reader-origin">
                {local ? source.filename : 'Notion'}
                {page && <span>{page.excerpt ? 'Excerpt' : 'Page text'}</span>}
              </div>
              <h2>{page?.title || title}</h2>
              {typeof result === 'string' ? (
                <>
                  <p role="alert">{result}</p>
                  <button onClick={() => void read()}>Retry preview</button>
                </>
              ) : !result ? (
                <p role="status">Opening…</p>
              ) : 'blocks' in result ? (
                <PageText page={result} />
              ) : (
                <DeferredPresentation
                  load={loadContent}
                  componentProps={{ preview: result }}
                  fallback={<p role="status">Preparing preview…</p>}
                  renderError={(retry) => <button onClick={retry}>Retry preview</button>}
                />
              )}
              {page?.excerpt && page.blocks.length > 0 && (
                <small>Some content is only available in the original page.</small>
              )}
            </article>
          </div>
        )}
      </dialog>
    </>
  )
}
