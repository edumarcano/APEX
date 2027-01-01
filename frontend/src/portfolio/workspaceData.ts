import { workspaceSources } from './workspaceSources'
import { workspaceRequest, WorkspaceError } from './requests'
import type { Thought, ThoughtDraft, WorkspaceProject, Portfolio, Board, ThoughtGroup } from './types'

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function nullable(value: unknown) {
  return value === null || typeof value === 'string'
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
function writing(v: Record<string, unknown>) {
  return (
    typeof v.id === 'string' &&
    positive(v.revision) &&
    typeof v.text === 'string' &&
    nullable(v.project_id) &&
    nullable(v.scheduled_at) &&
    (v.scheduled_at === null || Number.isFinite(Date.parse(v.scheduled_at))) &&
    nullable(v.next_visit_after) &&
    ['note', 'thinking', 'decided'].some((i) => i === v.intent) &&
    Array.isArray(v.links) &&
    v.links.every(
      (l) =>
        record(l) &&
        ['thought', 'item', 'reference'].some((k) => k === l.kind) &&
        typeof l.target === 'string',
    )
  )
}
function thought(v: unknown): v is Thought {
  return (
    record(v) &&
    writing(v) &&
    positive(v.text_version) &&
    nullable(v.group_id) &&
    typeof v.bookmarked === 'boolean' &&
    (v.decision_version === null || positive(v.decision_version)) &&
    nullable(v.created_at) &&
    nullable(v.edited_at) &&
    (v.completed === undefined || typeof v.completed === 'boolean') &&
    typeof v.archived === 'boolean'
  )
}
function draft(v: unknown): v is ThoughtDraft {
  return (
    record(v) &&
    writing(v) &&
    nullable(v.thought_id) &&
    nullable(v.group_id) &&
    nullable(v.origin) &&
    nullable(v.operation_id) &&
    (v.base_text_version == null || positive(v.base_text_version)) &&
    (v.expected_revision === null || positive(v.expected_revision)) &&
    ['home', 'project', 'edit', 'history', 'develop'].some((c) => c === v.context)
  )
}
function activity(v: unknown) {
  return (
    record(v) &&
    [v.saved, v.active, v.weeks].every((n) => n === 0 || positive(n)) &&
    typeof v.weeks === 'number' &&
    v.weeks <= 8 &&
    typeof v.days_since_edit === 'number' &&
    Number.isFinite(v.days_since_edit) &&
    v.days_since_edit >= 0
  )
}
function project(v: unknown): v is WorkspaceProject {
  return (
    record(v) &&
    activity(v.activity) &&
    (v.has_logo === undefined || typeof v.has_logo === 'boolean') &&
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    (v.bookmark === undefined || nullable(v.bookmark)) &&
    positive(v.revision) &&
    (v.color === null || (typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color))) &&
    nullable(v.completed_at) &&
    (v.position === 0 || positive(v.position)) &&
    ['focus', 'deck', 'archived'].some((p) => p === v.placement)
  )
}
function checked<T>(data: unknown, guard: (v: unknown) => v is T): T[] {
  if (!Array.isArray(data) || !data.every(guard)) throw new Error('Invalid workspace list')
  return data
}
export type ProjectChange =
  | { action: 'edit'; name: string; color: string | null; logo?: string | null }
  | { action: 'archive'; replacement?: string }
  | { action: 'restore' | 'complete' | 'reopen' }

export type HistoryVersion = { number: number; text: string; at: string | null; decision: boolean }
export type Moment = {
  event: string
  node: string
  title: string
  kind: string
  at: string
  visit: string | null
  actions: string[]
  versions: HistoryVersion[]
  links: string[]
}
function moment(v: unknown): v is Moment {
  return (
    record(v) &&
    typeof v.event === 'string' &&
    typeof v.node === 'string' &&
    typeof v.title === 'string' &&
    typeof v.kind === 'string' &&
    typeof v.at === 'string' &&
    Number.isFinite(Date.parse(v.at)) &&
    nullable(v.visit) &&
    [v.actions, v.links].every((list) => Array.isArray(list) && list.every((x) => typeof x === 'string')) &&
    Array.isArray(v.versions) &&
    v.versions.every(
      (r) =>
        record(r) &&
        positive(r.number) &&
        typeof r.text === 'string' &&
        nullable(r.at) &&
        typeof r.decision === 'boolean',
    )
  )
}

export function historyClock() {
  let token: string | undefined
  let last = 0
  function begin() {
    token = crypto.randomUUID()
    last = Date.now()
  }
  function activity() {
    const now = Date.now()
    if (token && (now - last >= 1800000 || now < last)) begin()
    last = now
  }
  return {
    begin,
    activity,
    stamp(path: string) {
      activity()
      return token ? path + (path.includes('?') ? '&' : '?') + 'visit=' + token : path
    },
  }
}

export function workspaceClient(mode: Portfolio['mode'], invalidate: () => void, beginSync?: import('./crest').BeginSync) {
  const clock = historyClock()
  async function request(path: string, method?: string, body?: unknown, signal?: AbortSignal) {
    try {
      return await workspaceRequest(mode, path, method, body, signal)
    } catch (e) {
      if (e instanceof WorkspaceError && e.status === 412) invalidate()
      throw e
    }
  }
  return {
    mode,
    clock,
    sources: workspaceSources(mode, invalidate, clock.stamp, beginSync),
    async erasure(project: string, note?: Thought) {
      const path = 'projects/' + encodeURIComponent(project) + '/erasure?'
        + (note ? 'thought=' + encodeURIComponent(note.id) : '')
      const impact = await request(path, 'POST')
      if (!record(impact) || typeof impact.proof !== 'string' || !/^[a-f0-9]{64}$/.test(impact.proof)
        || typeof impact.name !== 'string' || ![impact.thoughts,impact.versions,impact.drafts,impact.references]
          .every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)) throw Error()
      const title = note ? 'the thought "' + note.text.slice(0,80) + '"' : 'the project "' + impact.name + '"'
      return {
        title,
        summary: impact.thoughts + ' thoughts, ' + impact.versions + ' versions, ' + impact.drafts +
          ' drafts and ' + impact.references + ' references will be removed with their local history.',
        async confirm() {
          const result = await request(path + '&confirm=' + impact.proof, 'POST')
          if (!record(result) || result.deleted !== true) throw Error()
        },
      }
    },
    async memory(id: string, signal: AbortSignal) {
      const data = await request('memory/' + encodeURIComponent(id), 'GET', undefined, signal)
      if (!record(data) || data.item_id !== id || data.kind !== 'notion' ||
        typeof data.title !== 'string' || typeof data.text !== 'string') throw new Error('Unavailable')
      return data.title + '\n\n' + data.text
    },
    async history(id: string, signal: AbortSignal, archived = false) {
      const data = await request(
        'projects/' + encodeURIComponent(id) + '/history' + (archived ? '?archived=true' : ''),
        'GET',
        undefined,
        signal,
      )
      if (!record(data) || data.project_id !== id) throw new Error('Unexpected History project')
      return checked(data.moments, moment)
    },
    async projects(signal?: AbortSignal) {
      const data = await request('projects', 'GET', undefined, signal)
      if (!record(data) || data.mode !== mode || !(data.revision === 0 || positive(data.revision)))
        throw new Error('Invalid project snapshot')
      const list = checked(data.projects, project)
      if (list.filter((p) => p.placement === 'focus').length > 4) throw new Error('Invalid focus')
      return { projects: list, revision: data.revision as number }
    },
    async logo(id: string, signal: AbortSignal) {
      const data = await request('projects/' + encodeURIComponent(id) + '/logo', 'GET', undefined, signal)
      if (
        !record(data) ||
        !(data.logo === null || (typeof data.logo === 'string' && /^[0-9a-f]{32768}$/.test(data.logo)))
      )
        throw new Error('Invalid logo')
      return data.logo
    },
    async manage(
      project: WorkspaceProject,
      expected_revision: number,
      change: ProjectChange,
      operation_id: string,
    ) {
      const body = { ...change, operation_id, expected_revision, project_revision: project.revision }
      const data = await request('projects/' + encodeURIComponent(project.id) + '/manage', 'POST', body)
      if (!record(data) || !positive(data.revision)) throw new Error('Invalid project receipt')
      return data.revision
    },
    async arrange(expected_revision: number, focus: string[], deck: string[]) {
      const payload = { expected_revision, focus, deck, operation_id: crypto.randomUUID() }
      const send = () => request('arrange', 'POST', payload)
      let response
      try {
        response = await send()
      } catch (error) {
        if (error instanceof WorkspaceError && error.status < 500) throw error
        response = await send()
      }
      if (!record(response) || !positive(response.revision)) throw new Error('Invalid arrangement receipt')
      return response.revision
    },
    async create(name: string, operation_id: string, color: string, logo?: string) {
      const data = await request('projects', 'POST', { name, operation_id, color, logo })
      if (!project(data)) throw new Error('Invalid project')
      return data
    },
    async thoughts(id: string | null, signal?: AbortSignal, includeArchived = false) {
      const data = checked(
        await request(
          id === null ? (includeArchived ? 'general?include_archived=true' : 'general') : 'projects/' + encodeURIComponent(id) + '/thoughts',
          'GET',
          undefined,
          signal,
        ),
        thought,
      )
      if (data.some((t) => t.project_id !== id || (!includeArchived && t.archived)))
        throw new Error('Unexpected thought destination')
      return data
    },
    async board(id: string, signal?: AbortSignal, archived = false): Promise<Board> {
      const data = await request(
        'projects/' + encodeURIComponent(id) + (archived ? '/archived' : '/board'),
        'GET',
        undefined,
        signal,
      )
      if (!record(data)) throw new Error('Invalid board')
      const thoughts = checked(data.thoughts, thought)
      const titles = data.link_titles
      if (titles !== undefined && (!record(titles) || Object.values(titles).some(v => typeof v !== 'string')))
        throw new Error('Invalid source titles')
      if (thoughts.some((t) => t.project_id !== id)) throw new Error('Unexpected project')
      return {
        thoughts,
        link_titles: titles as Board['link_titles'],
        groups: checked(
          data.groups,
          (v): v is ThoughtGroup => record(v) && typeof v.id === 'string' && typeof v.name === 'string',
        ),
        references: checked(
          data.references,
          (v): v is Board['references'][number] =>
            record(v) &&
            typeof v.id === 'string' &&
            typeof v.title === 'string' &&
            typeof v.available === 'boolean',
        ),
      }
    },
    async scheduled(signal?: AbortSignal) {
      const list = checked(await request('scheduled', 'GET', undefined, signal), thought)
      if (list.some((t) => !t.scheduled_at || t.archived || t.completed)) throw new Error('Invalid scheduled thought')
      return list
    },
    async drafts(signal?: AbortSignal) {
      return checked(await request('drafts', 'GET', undefined, signal), draft)
    },
    async preserve(d: ThoughtDraft) {
      const saved = await request('drafts', 'PUT', d)
      if (!record(saved) || saved.id !== d.id || saved.revision !== d.revision)
        throw new Error('Invalid recovery response')
    },
    async discard(d: ThoughtDraft) {
      await request('drafts/discard', 'POST', { id: d.id, revision: d.revision })
    },
    async commit(
      path: 'thoughts' | 'file' | 'undo' | 'organize' | 'owner-message',
      body: { operation_id: string } & Record<string, unknown>,
      changed?: (id: string | null) => void,
    ) {
      const parse = (result: unknown) => {
        if (!record(result) || result.operation_id !== body.operation_id) throw new Error('Invalid receipt')
        const rows = checked(result.thoughts, thought)
        if (!rows.length && !['group', 'remove', 'revert'].includes(String(result.action)))
          throw new Error('Empty receipt')
        if (result.changed === true)
          changed?.(typeof result.project_id === 'string' ? result.project_id : (rows[0]?.project_id ?? null))
        return rows
      }
      try {
        return parse(await request(clock.stamp(path), 'POST', body))
      } catch (e) {
        if (e instanceof WorkspaceError && e.status < 500) throw e
        try {
          return parse(await request('operations/' + encodeURIComponent(body.operation_id)))
        } catch (check) {
          if (!(check instanceof WorkspaceError) || check.status !== 404) throw check
        }
        return parse(await request(clock.stamp(path), 'POST', body))
      }
    },
  }
}
export type WorkspaceClient = ReturnType<typeof workspaceClient>
