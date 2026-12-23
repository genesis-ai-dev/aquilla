import { useEffect, useState } from "react"
import { CLOSED_FILE_REFERENCES_MENU, referencesMenuFor, type FileReferencesMenuState } from "@/components/timeline/ReferencesMenu"

/**
 * Question 279: the References dropdown beside History (closed, at its
 * button, or at a link mark in the files list), for the file it was opened
 * on. It closes when another file opens, and when the file stops being
 * joined (its button goes), so it never comes back open on its own.
 */
export function useReferencesMenu(activeFileId: string | null, joined: boolean) {
  const [menu, setMenu] = useState<FileReferencesMenuState>(CLOSED_FILE_REFERENCES_MENU)
  useEffect(() => {
    setMenu((m) => referencesMenuFor(m, activeFileId, joined))
  }, [activeFileId, joined])
  return [menu, setMenu] as const
}
