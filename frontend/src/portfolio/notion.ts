import { isRecord } from './data'

type Page = { id: string; title: string; url: string }
type Source = Page & { generation: string }
type Note = Page & { preview: string; version: string }
type Snapshot = {
  configured: boolean
  source: Source | null
  last_success_at: string | null
  status: 'unlinked' | 'ready' | 'offline' | 'denied' | 'unconfigured' | 'limited' | 'error'
  notes: Note[]
  truncated: boolean
}

function isPage(value: unknown): value is Page {
  return isRecord(value) && typeof value.id === 'string' && /^[a-f0-9]{32}$/.test(value.id) &&
    value.url === `https://www.notion.so/${value.id}` && typeof value.title === 'string'
}

function isSource(value: unknown): value is Source {
  return isRecord(value) && typeof value.generation === 'string' && /^[a-f0-9]{32}$/.test(value.generation) && isPage(value)
}

function isNote(value: unknown): value is Note {
  return isRecord(value) && typeof value.preview === 'string' &&
    typeof value.version === 'string' && value.version.trim().length > 0 && isPage(value)
}

export function parseNotion(value: unknown): Snapshot {
  if (!isRecord(value) || typeof value.configured !== 'boolean' || typeof value.truncated !== 'boolean' ||
      !(value.source === null || isSource(value.source)) ||
      !(value.last_success_at === null || typeof value.last_success_at === 'string' && Number.isFinite(Date.parse(value.last_success_at))) ||
      typeof value.status !== 'string' || !['unlinked', 'ready', 'offline', 'denied', 'unconfigured', 'limited', 'error'].includes(value.status) ||
      !Array.isArray(value.notes) || !value.notes.every(isNote) ||
      new Set(value.notes.map(note => note.id)).size !== value.notes.length) {
    throw new Error('Invalid Notion snapshot')
  }
  const snapshot = value as Snapshot
  if (!snapshot.source || snapshot.status === 'denied' || snapshot.status === 'unlinked') {
    return { ...snapshot, notes: [], truncated: false }
  }
  return snapshot
}

export function isNotionUrl(input: string) {
  // Check the raw authority and path before browser URL normalization can hide a port or backslash.
  if (input.length > 2048 || /[\s\\]/.test(input) ||
      [...input].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false
  const parts = /^https:\/\/([^/?#]+)\/([^?#]*)/i.exec(input)
  if (!parts || !/^(?:(?:www\.)?notion\.so|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)?notion\.site)$/i.test(parts[1])) return false
  const slug = parts[2].replace(/\/$/, '').split('/').at(-1) ?? ''
  return /^(?:.+-)?(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(slug)
}
