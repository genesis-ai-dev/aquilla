// What a term surface needs to store or play a pronunciation clip: the project
// and a way to get its sync-token. A context because the term popover sits at
// the bottom of the editor's row tree, and only the workspace has the token.
// A surface with no provider above it shows the phonetic spelling and no
// Play button.

import { createContext, useContext } from "react"

export interface TermAudioAccess {
  projectId: string
  /** Any file-scoped sync-token for the project works; the route checks the project only. */
  getToken: (fileId: string) => Promise<string | null>
}

export const TermAudioContext = createContext<TermAudioAccess | null>(null)

export function useTermAudio(): TermAudioAccess | null {
  return useContext(TermAudioContext)
}
