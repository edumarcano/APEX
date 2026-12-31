import { useLayoutEffect, useRef, useState } from 'react'
import type { ConversationAttachment, LynxScope } from '../types/runs'
import type { Thought } from './types'
import type { WorkspaceClient } from './workspaceData'

type Receipt = { message: string; id?: string; rows: Thought[]; summary: string }

export function useOwnerMessage(api: WorkspaceClient, scope: LynxScope, draft: string,
  context: ConversationAttachment | undefined, changed: (id: string | undefined, rows: Thought[]) => void,
  sent: () => void) {
  const message = draft.trim()
  const command =
    /^save (?:a |this )?(?:thought|note):\s*.+$/is.test(message) ||
    /^create (?:a )?group (?:called )?[^?\n]{1,64}$/i.test(message) ||
    /^remind me (?:about (?:this|this thought) )?in [1-9]\d{0,2} (hours?|days?|weeks?)$/i.test(message) ||
    /^(?:move|group|organize) (this thought|all(?: \d+)? thoughts|unsorted thoughts) (?:in|into|to) (?:group )?[^?\n]{1,64}$/i.test(message)
  const [receipt, setReceipt] = useState<Receipt>()
  const [error, report] = useState('')
  const [pending, setPending] = useState(false)
  const current = useRef<AbortController | null>(null)
  const project = scope.kind === 'project' ? scope.project_id : undefined
  useLayoutEffect(() => () => current.current?.abort(), [scope])
  function clear() {
    report('')
    setReceipt(undefined)
  }
  async function run(undo?: Receipt) {
    if (current.current) return
    const controller = new AbortController()
    current.current = controller
    report('')
    setPending(true)
    try {
      if (scope.kind === 'all') return report('Choose one project or General first.')
      const operation_id = crypto.randomUUID()
      if (undo) {
        const rows = await api.commit('undo', {operation_id, receipt: undo.id})
        changed(project, rows)
        setReceipt({...undo, id: undefined, rows, summary: 'Undone.'})
        return
      }
      const targets: {id:string; revision:number}[] = []
      const single = /^(remind me |(?:move|group|organize) this thought )/i.test(message)
      if (single) {
        if (context?.item_kind !== 'thought' || !context.revision || context.project_id !== (project ?? ''))
          return report('Attach one saved thought with + and try again.')
        targets.push({id: context.item_id, revision: context.revision})
      } else if (context) return report('Remove the attachment or specify this thought.')
      else if (/^(move|group|organize) /i.test(message)) {
        if (!project) return report('Choose a project first.')
        const all = await api.thoughts(project, controller.signal)
        controller.signal.throwIfAborted()
        const unsorted = /^(move|group|organize) unsorted /i.test(message)
        for (const t of all) if (!unsorted || !t.group_id) targets.push({id:t.id,revision:t.revision})
      }
      const rows = await api.commit('owner-message', {operation_id, project_id: project ?? null, message, targets})
      changed(project, rows)
      const summary = /^save /i.test(message) ? 'Saved one thought.' :
        /^remind /i.test(message) ? 'Reminder set for ' + new Date(rows[0].scheduled_at!).toLocaleString() + '.' :
        rows.length ? 'Moved ' + rows.length + (rows.length === 1 ? ' thought.' : ' thoughts.') : 'Group created.'
      setReceipt({message, rows, summary, id: operation_id})
      sent()
    } catch {
      if (!controller.signal.aborted) report(undo ? 'Could not undo. Check for newer changes.' :
        'Check the selection. Try "Move unsorted thoughts to Ideas" or "Remind me in 2 days".')
    } finally {
      current.current = null
      setPending(false)
    }
  }
  return {command, receipt, pending, error, clear, send: () => run(), undo: () => run(receipt)}
}
