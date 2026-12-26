import { createContext, useContext } from 'react'
import type { LynxItem } from '../types/runs'

export type { LynxItem }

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
