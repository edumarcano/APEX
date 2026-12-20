export const API_BASE = 'http://127.0.0.1:8000'

export const API_RUNTIME_IDENTITY = `${API_BASE}/api/v1/runtime`

export const API_ENDPOINTS = {
  readiness: `${API_BASE}/api/v1/health/ready`,
  portfolio: `${API_BASE}/api/v1/portfolio`,
  cortexLocalModelLoad: `${API_BASE}/api/v1/cortex/local-model/load`,
  cortexLocalModelUnload: `${API_BASE}/api/v1/cortex/local-model/unload`,
  cortexAgent: `${API_BASE}/api/v1/cortex/agent`,
  cortexModelVerify: `${API_BASE}/api/v1/cortex/models/verify`,
  cortexConversations: `${API_BASE}/api/v1/cortex/conversations`,
  cortexConversation: (conversationId: string) => `${API_BASE}/api/v1/cortex/conversations/${encodeURIComponent(conversationId)}`,
  cortexConversationRuns: (conversationId: string) => `${API_BASE}/api/v1/cortex/conversations/${encodeURIComponent(conversationId)}/runs`,
  cortexRuns: (params?: { status?: string; limit?: number }) => {
    const query = new URLSearchParams()
    if (params?.status) query.set('status', params.status)
    if (params?.limit) query.set('limit', String(params.limit))
    const qs = query.toString()
    return qs ? `${API_BASE}/api/v1/cortex/runs?${qs}` : `${API_BASE}/api/v1/cortex/runs`
  },
  cortexRunCancel: (runId: string) => `${API_BASE}/api/v1/cortex/runs/${encodeURIComponent(runId)}/cancel`,
  cortexRunEvents: (runId: string) => `${API_BASE}/api/v1/cortex/runs/${encodeURIComponent(runId)}/events`,
  activityReportFolderStatus: `${API_BASE}/api/v1/activity/report-folder/status`,
  briefingSessions: (params?: { limit?: number; offset?: number }) => {
    const query = new URLSearchParams()
    if (params?.limit) query.set('limit', String(params.limit))
    if (params?.offset) query.set('offset', String(params.offset))
    const qs = query.toString()
    return qs ? API_BASE + '/api/v1/briefing-sessions?' + qs : API_BASE + '/api/v1/briefing-sessions'
  },
  briefingSession: (sessionId: string) => API_BASE + '/api/v1/briefing-sessions/' + encodeURIComponent(sessionId),
  briefingSessionEvidence: (sessionId: string, evidenceId: string) => API_BASE + '/api/v1/briefing-sessions/' + encodeURIComponent(sessionId) + '/evidence/' + encodeURIComponent(evidenceId),
  briefingSessionPresented: (sessionId: string) => API_BASE + '/api/v1/briefing-sessions/' + encodeURIComponent(sessionId) + '/presented',
  config: `${API_BASE}/api/v1/config`,
  googleCalendarCalendars: `${API_BASE}/api/v1/google-calendar/calendars`,
  mcpStatus: `${API_BASE}/api/v1/mcp/status`,
  llamaCppStatus: `${API_BASE}/api/v1/llama-cpp/status`,
  microsoftTodoStatus: `${API_BASE}/api/v1/microsoft-todo/status`,
  settings: `${API_BASE}/api/v1/settings`,
} as const
