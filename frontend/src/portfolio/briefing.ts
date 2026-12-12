import { isRecord } from './data'

export const sourceNames = {
  pin: 'Pin', github: 'GitHub', notion: 'Notion note', link: 'Link', waiting: 'Waiting',
}
export const claimNames = { recorded: 'Recorded', inference: 'Inference', conflict: 'Conflict' }
type Candidate = { key: string; title: string; kind: keyof typeof sourceNames; remote: boolean; location?: string | null }
type Evidence = { id: string; title: string; kind: string; excerpt: string; url: string | null }
export type Preview = {
  token: string
  model: { display_name: string; model_id: string; provider: string; available: boolean; reason: string | null }
  sources: Evidence[]
}
export type Claim = { kind: keyof typeof claimNames; text: string; citations: string[] }

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function parseCandidates(value: unknown): Candidate[] {
  if (!isRecord(value) || !Array.isArray(value.sources) ||
      !value.sources.every((item): item is Candidate => isRecord(item) && nonempty(item.key) &&
        nonempty(item.title) && nonempty(item.kind) && Object.hasOwn(sourceNames, item.kind) &&
        (item.location == null || nonempty(item.location)) &&
        typeof item.remote === 'boolean' && (!item.remote || item.kind === 'github' || item.kind === 'notion')) ||
      new Set(value.sources.map(item => item.key)).size !== value.sources.length) {
    throw new Error('Invalid briefing choices')
  }
  return value.sources
}

export function parsePreview(value: unknown, selectedCount: number): Preview {
  if (!isRecord(value) || !nonempty(value.token) || !isRecord(value.model) ||
      !nonempty(value.model.display_name) || !nonempty(value.model.model_id) || !nonempty(value.model.provider) ||
      typeof value.model.available !== 'boolean' || !(value.model.reason === null || typeof value.model.reason === 'string') ||
      !Array.isArray(value.sources) || value.sources.length !== selectedCount ||
      !value.sources.every((item): item is Evidence => isRecord(item) && nonempty(item.id) &&
        nonempty(item.title) && nonempty(item.kind) && typeof item.excerpt === 'string' &&
        (item.url === null || typeof item.url === 'string')) ||
      new Set(value.sources.map(item => item.id)).size !== value.sources.length) {
    throw new Error('Invalid preview')
  }
  return value as Preview
}

export function parseClaims(value: unknown, preview: Preview): Claim[] {
  const ids = new Set(preview.sources.map(source => source.id))
  if (!isRecord(value) || !Array.isArray(value.claims) || !value.claims.length ||
      !value.claims.every((claim): claim is Claim => isRecord(claim) && nonempty(claim.kind) &&
        Object.hasOwn(claimNames, claim.kind) && nonempty(claim.text) && Array.isArray(claim.citations) &&
        claim.citations.length > 0 && claim.citations.every((id: unknown) => nonempty(id) && ids.has(id)))) {
    throw new Error('Invalid briefing')
  }
  return value.claims
}
