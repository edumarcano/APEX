import { createContext, useContext } from 'react'

export type LynxItem = {
  project_id: string
  item_kind: 'project' | 'github' | 'pin' | 'reference'
  item_id: string
}

export type LynxCitation = LynxItem & { requestId: number }

type LynxActions = {
  open: (item?: LynxItem) => void
  citation?: LynxCitation
  acknowledge: (requestId: number) => void
}

export const LynxContext = createContext<LynxActions>({
  open: () => {},
  acknowledge: () => {},
})

export function useLynx() {
  return useContext(LynxContext)
}
