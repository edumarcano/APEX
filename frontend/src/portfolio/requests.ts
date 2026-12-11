import { API_ENDPOINTS } from '../lib/api'
import type { Portfolio } from './types'

export const portfolioResumeUrl = `${API_ENDPOINTS.portfolio}/resume`

export const githubRequestDeadline = 30_000

export function requestSignal(signal: AbortSignal, deadline = 10_000) {
  return AbortSignal.any([signal, AbortSignal.timeout(deadline)])
}

export function modeHeaders(mode: Portfolio['mode']) {
  return { 'X-APEX-Portfolio-Mode': mode }
}

export function projectPinsUrl(projectId: string) {
  return `${API_ENDPOINTS.portfolio}/projects/${encodeURIComponent(projectId)}/pins`
}

export function pinUrl(pinId: string) {
  return `${API_ENDPOINTS.portfolio}/pins/${encodeURIComponent(pinId)}`
}

export const catchUpBatchSize = 100

export async function acknowledgeShipping(projectId: string, mode: Portfolio['mode'], itemIds: string[], signal: AbortSignal) {
  const response = await fetch(`${API_ENDPOINTS.portfolio}/projects/${encodeURIComponent(projectId)}/catch-up`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...modeHeaders(mode) },
    body: JSON.stringify({ item_ids: itemIds }), signal: requestSignal(signal),
  })
  if (response.status === 412) return { kind: 'mode-changed' } as const
  if (!response.ok) throw new Error('Catch-up could not be saved')
  const value: unknown = await response.json()
  const submitted = new Set(itemIds)
  if (!value || typeof value !== 'object' || !('acknowledged_item_ids' in value) ||
      !Array.isArray(value.acknowledged_item_ids) || !value.acknowledged_item_ids.every((id: unknown) => typeof id === 'string' && submitted.has(id))) {
    throw new Error('Invalid catch-up receipt')
  }
  return { kind: 'saved', ids: new Set<string>(value.acknowledged_item_ids) } as const
}
