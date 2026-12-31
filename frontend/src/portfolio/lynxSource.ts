import { parseProjectReferences, parseProjectsHome, projectChoiceUrls, projectRequest, projectsHomeUrl,
  type ReferenceLinkPolicy } from './projectChoices'
import { queryProjectLibrary } from './projectLibrary'
import type { LynxItem } from './lynxContext'
import type { Portfolio } from './types'

// A saved answer can outlive both tracking and the item. Only read local projections.
export async function sourceAvailable(item: LynxItem, mode: Portfolio['mode'], signal: AbortSignal,
  policy: ReferenceLinkPolicy) {
  const { project_id: project, item_kind: kind, item_id: id } = item
  const snapshot = await projectRequest(projectsHomeUrl, signal, mode)
  const home = parseProjectsHome(await snapshot.json())
  signal.throwIfAborted()
  if (home.mode !== mode || !home.projects.some(entry => entry.id === project)) return false
  if (kind === 'thought') return false
  if (kind === 'project') return id === project
  if (kind === 'reference') {
    const response = await projectRequest(projectChoiceUrls(project).references, signal, mode)
    const data = await response.json()
    signal.throwIfAborted()
    return !!parseProjectReferences(data, project, mode, policy).references.find(ref => ref.id === id)?.available
  }
  const page = await queryProjectLibrary(project, mode,
    { key: { kind, id }, source: kind === 'pin' ? 'pins' : 'github' }, signal, policy)
  return !!page.rows[0]?.available
}
