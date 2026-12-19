import { useContext, useEffect, useEffectEvent, useMemo, useState } from 'react'

import { matchesRepositoryLinks } from './data'
import { ProjectRequestError, type ReferenceLinkPolicy } from './projectChoices'
import { queryProjectLibrary, type ProjectLibraryRow } from './projectLibrary'
import type { Portfolio, RepositoryLinks } from './types'
import { ProjectModeConflict } from './useProjectSnapshot'

type Pins = {
  recent: ProjectLibraryRow[]
  placed: Map<string, ProjectLibraryRow>
  links: RepositoryLinks
}

async function readPins(
  projectId: string, mode: Portfolio['mode'], policy: ReferenceLinkPolicy, placedIds: string[], signal: AbortSignal,
): Promise<Pins> {
  const active = await queryProjectLibrary(projectId, mode, { scope: 'pins', sort: 'recent' }, signal, policy)
  const wanted = new Set(placedIds)
  const placed = new Map<string, ProjectLibraryRow>()
  function collect(rows: ProjectLibraryRow[]) {
    for (const row of rows) {
      if (row.in_focus && wanted.delete(row.key.id)) placed.set(row.key.id, row)
    }
  }

  // The active page can cover placements beyond the six visible notes.
  collect(active.rows)
  let cursor: string | undefined
  const seen = new Set<string>()
  while (wanted.size) {
    const page = await queryProjectLibrary(projectId, mode, { source: 'pins', state: 'in_focus', cursor }, signal, policy)
    if (page.revision !== active.revision || page.desk_revision !== active.desk_revision ||
        !matchesRepositoryLinks(active.repository_links, page.repository_links)) throw new Error('Desk changed')
    collect(page.rows)
    if (!page.next_cursor || !wanted.size) break
    cursor = page.next_cursor
    if (seen.has(cursor)) throw new Error('Repeated Library cursor')
    seen.add(cursor)
  }
  return { recent: active.rows.filter(row => !row.in_focus && !placedIds.includes(row.key.id)).slice(0, 6), placed, links: active.repository_links }
}

export function useDeskPins(
  projectId: string, mode: Portfolio['mode'], policy: ReferenceLinkPolicy, version: string, placedIds: string[],
) {
  const invalidate = useContext(ProjectModeConflict)
  const [attempt, setAttempt] = useState(0)
  const ids = JSON.stringify([...new Set(placedIds)].sort())
  const request = useMemo(() => ({ projectId, mode, version, ids, attempt }), [projectId, mode, version, ids, attempt])
  const [result, setResult] = useState<{ request: typeof request; pins: Pins | null }>()
  const load = useEffectEvent((signal: AbortSignal) => readPins(projectId, mode, policy, placedIds, signal))
  const onModeConflict = useEffectEvent(() => invalidate?.())

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal).then(pins => {
      if (!controller.signal.aborted) setResult({ request, pins })
    }, error => {
      if (controller.signal.aborted) return
      if (error instanceof ProjectRequestError && error.status === 412) onModeConflict()
      setResult({ request, pins: null })
    })
    return () => controller.abort()
  }, [request])

  const loading = result?.request !== request
  const pins = loading ? null : result.pins
  const current = pins && matchesRepositoryLinks(pins.links, policy.repositoryLinksByMode[mode] ?? {}) ? pins : null
  return {
    recent: current?.recent ?? [],
    placed: current?.placed ?? new Map<string, ProjectLibraryRow>(),
    loading,
    failed: !loading && !current,
    retry: () => setAttempt(value => value + 1),
  }
}
