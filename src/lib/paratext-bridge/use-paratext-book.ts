// One Paratext book, read from disk for display and re-read whenever Paratext
// or Send/Receive changes the file.
//
// Deliberately never touches `bridgeStore`: the last-seen units there are the
// base an opened project's sync compares against, and looking at a book must
// not move it.

import { useCallback, useEffect, useState } from "react"
import { buildReadingPage, type ReadingPage } from "./reading-page"
import { onParatextFileChanged, paratextTauri } from "./tauri"
import type { BridgeProject } from "./use-paratext-discovery"

export interface BookState {
  page: ReadingPage | null
  error: string | null
}

export function useParatextBook(project: BridgeProject | null, fileName: string | null): BookState {
  const [state, setState] = useState<BookState>({ page: null, error: null })

  const read = useCallback(async (): Promise<BookState> => {
    if (!project || !fileName) return { page: null, error: null }
    try {
      const bytes = await paratextTauri.readFile(project.path, fileName)
      return { page: buildReadingPage(bytes, { fileName, rightToLeft: project.settings.rightToLeft }), error: null }
    } catch (e) {
      return { page: null, error: e instanceof Error ? e.message : String(e) }
    }
  }, [project, fileName])

  useEffect(() => {
    if (!project || !fileName) return
    let cancelled = false
    // Only the newest read may land: a slow first read must not replace the
    // text a later file change brought.
    let latest = 0
    const load = async () => {
      const mine = ++latest
      const next = await read()
      if (!cancelled && mine === latest) setState(next)
    }
    void load()
    let unlisten: (() => void) | null = null
    void paratextTauri.watch(project.path).catch(() => {})
    void onParatextFileChanged((e) => {
      if (e.projectPath === project.path && e.fileName === fileName) void load()
    }).then((fn) => { if (cancelled) fn(); else unlisten = fn })
    return () => {
      cancelled = true
      unlisten?.()
      void paratextTauri.unwatch(project.path).catch(() => {})
    }
  }, [project, fileName, read])

  return state
}
