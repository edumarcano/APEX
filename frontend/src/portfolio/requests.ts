import { API_ENDPOINTS } from '../lib/api'
import type { Portfolio } from './types'

export const portfolioResumeUrl = `${API_ENDPOINTS.portfolio}/resume`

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
