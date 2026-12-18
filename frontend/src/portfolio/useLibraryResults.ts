import { useContext, useEffect, useEffectEvent, useMemo, useState } from 'react'

import { matchesRepositoryLinks } from './data'
import { ProjectRequestError, type ReferenceLinkPolicy } from './projectChoices'
import { queryProjectLibrary, type ProjectLibraryPage, type ProjectLibraryQuery, type ProjectLibraryRow } from './projectLibrary'
import type { Portfolio } from './types'
import { ProjectModeConflict } from './useProjectSnapshot'

export type LibraryScope = {
  projectId: string
  mode: Portfolio['mode']
  linkPolicy: ReferenceLinkPolicy
  version: string
}

export function useLibraryResults(
  { projectId, mode, version, linkPolicy }: LibraryScope,
  query: ProjectLibraryQuery | null, depth: number, delay = 0, find?: ProjectLibraryRow['key'],
  onCursorConflict?: () => void,
) {
  const invalidate = useContext(ProjectModeConflict)
  const [attempt, setAttempt] = useState(0)
  const filter = query && JSON.stringify([query, find])
  const request = useMemo(() => ({ projectId, mode, version, filter, attempt }), [projectId, mode, version, filter, attempt])
  const [result, setResult] = useState<{ request: typeof request; page: ProjectLibraryPage | null; depth: number }>()
  const current = result?.request === request ? result : undefined
  const latest = linkPolicy.repositoryLinksByMode[mode] ?? {}
  const stale = !!current?.page && !matchesRepositoryLinks(current.page.repository_links, latest)
  const page = stale ? null : current?.page
  const load = useEffectEvent(async (signal: AbortSignal, restart = false) => {
    if (!query) return
    // Continue a stable snapshot. Replay from the beginning when a write invalidates its cursors.
    let combined = restart ? null : page
    let count = combined ? current!.depth : 0
    const seen = new Set<string>()
    while (count < depth && (!combined || combined.next_cursor)) {
      const cursor = combined?.next_cursor
      if (cursor && seen.has(cursor)) throw new Error('Repeated Library cursor')
      if (cursor) seen.add(cursor)
      const next = await queryProjectLibrary(projectId, mode, { ...query, cursor }, signal, linkPolicy)
      if (combined && (combined.revision !== next.revision || combined.desk_revision !== next.desk_revision ||
          !matchesRepositoryLinks(combined.repository_links, next.repository_links))) {
        throw new ProjectRequestError(409)
      }
      combined = combined ? { ...next, rows: combined.rows.concat(next.rows) } : next
      count++
      if (find && next.rows.some(({ key }) => key.kind === find.kind && key.id === find.id)) break
    }
    if (!signal.aborted && combined) setResult({ request, page: combined, depth: count })
  })
  const cursorConflict = useEffectEvent(() => onCursorConflict?.())
  const conflict = useEffectEvent(() => invalidate?.())
  useEffect(() => {
    if (!request.filter) return
    const controller = new AbortController()
    function run(restart = false) {
      void load(controller.signal, restart).catch(error => {
        if (controller.signal.aborted) return
        if (error instanceof ProjectRequestError) {
          if (error.status === 412) conflict()
          if (error.status === 409 && !restart) {
            cursorConflict()
            setResult(undefined)
            run(true)
            return
          }
        }
        setResult({ request, page: null, depth: 0 })
      })
    }
    const timer = delay ? window.setTimeout(run, delay) : undefined
    if (!delay) run()
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [request, depth, delay, stale])
  return {
    page, pending: !!query && (!current || stale || !find && !!page?.next_cursor && current.depth < depth),
    failed: !!query && current?.page === null,
    retry: () => setAttempt(value => value + 1),
  }
}
