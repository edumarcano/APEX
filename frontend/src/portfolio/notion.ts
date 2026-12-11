import { isRecord } from './data'

type Page = { id: string; title: string; url: string }
type Note = Page & { preview: string; version: string }
type Snapshot = {
  configured: boolean
  source: Page | null
  last_success_at: string | null
  status: 'unlinked' | 'ready' | 'offline' | 'denied' | 'unconfigured' | 'limited' | 'error'
  notes: Note[]
  truncated: boolean
}

function isPage(value: unknown): value is Page {
  return isRecord(value) && typeof value.id === 'string' && /^[a-f0-9]{32}$/.test(value.id) &&
    value.url === `https://www.notion.so/${value.id}` && typeof value.title === 'string'
}

function isNote(value: unknown): value is Note {
  return isRecord(value) && typeof value.preview === 'string' &&
    typeof value.version === 'string' && value.version.trim().length > 0 && isPage(value)
}

export function parseNotion(value: unknown): Snapshot {
  if (!isRecord(value) || typeof value.configured !== 'boolean' || typeof value.truncated !== 'boolean' ||
      !(value.source === null || isPage(value.source)) ||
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
  if (!URL.canParse(input)) return false
  const url = new URL(input)
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    /^(?:[\w-]+\.)*notion\.(?:so|site)$/i.test(url.hostname) &&
    /(?:\/|-)[0-9a-f]{8}(?:-?[0-9a-f]{4}){3}-?[0-9a-f]{12}\/?$/i.test(url.pathname)
}
