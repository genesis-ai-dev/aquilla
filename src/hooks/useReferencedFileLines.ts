// The lines of the files a person added as references (References panel), for
// their read-only rows on the open file's timeline. The same read the
// import-made reference uses (useDubLinkedText): each file's rows, both sides
// in the open language, one-shot after the editor's first paint, again on
// Refresh, and by themselves when the file changes. A failed refresh keeps the last good read (weak networks:
// going offline must not wipe a row that was there).

import { useCallback, useEffect, useRef, useState } from "react"

import { subtitleLinesFromRows, type DubSubtitleLine } from "@/lib/dub/reference-lane"
import { fetchAllFileCells } from "@/lib/sync/cells-read"

export interface ReferencedFileRead {
  status: "loading" | "ready" | "error"
  lines: ReadonlyMap<string, DubSubtitleLine>
  readAt: number | null
  refreshing: boolean
  refreshFailed: boolean
}

export interface UseReferencedFileLinesArgs {
  projectId: string | null
  /** The added references' file ids. */
  fileIds: readonly string[]
  lane: string
  enabled: boolean
  getToken: (fileId: string) => Promise<string | null>
}

const EMPTY: ReadonlyMap<string, DubSubtitleLine> = new Map()

export function useReferencedFileLines({ projectId, fileIds, lane, enabled, getToken }: UseReferencedFileLinesArgs): {
  reads: ReadonlyMap<string, ReferencedFileRead>
  reload(fileId: string): void
} {
  const [reads, setReads] = useState<ReadonlyMap<string, ReferencedFileRead>>(new Map())
  const getTokenRef = useRef(getToken)
  getTokenRef.current = getToken
  // Per file: the read in flight (a newer one wins) and the language its
  // lines in state were read in (a read in the same one is a refresh).
  const generation = useRef(new Map<string, number>())
  const readFor = useRef(new Map<string, string>())
  const started = useRef(new Map<string, string>())

  const read = useCallback(async (fileId: string) => {
    if (!projectId) return
    const gen = (generation.current.get(fileId) ?? 0) + 1
    generation.current.set(fileId, gen)
    const key = `${projectId}|${lane}`
    const isRefresh = readFor.current.get(fileId) === key
    setReads((cur) => {
      const next = new Map(cur)
      const was = cur.get(fileId)
      next.set(fileId, isRefresh && was
        ? { ...was, refreshing: true }
        : { status: "loading", lines: EMPTY, readAt: null, refreshing: false, refreshFailed: false })
      return next
    })
    try {
      const token = await getTokenRef.current(fileId)
      if (!token) throw new Error("No read token for the referenced file")
      const rows = await fetchAllFileCells(projectId, fileId, token, undefined, lane || undefined)
      if (generation.current.get(fileId) !== gen) return
      readFor.current.set(fileId, key)
      const lines = subtitleLinesFromRows(rows, lane)
      setReads((cur) => new Map(cur).set(fileId, { status: "ready", lines, readAt: Date.now(), refreshing: false, refreshFailed: false }))
    } catch (cause) {
      if (generation.current.get(fileId) !== gen) return
      console.warn("[references] couldn't read a referenced file", cause)
      setReads((cur) => {
        const was = cur.get(fileId)
        const next = new Map(cur)
        next.set(fileId, isRefresh && was
          ? { ...was, refreshing: false, refreshFailed: true }
          : { status: "error", lines: EMPTY, readAt: null, refreshing: false, refreshFailed: false })
        return next
      })
    }
  }, [projectId, lane])

  const idsKey = fileIds.join("|")
  useEffect(() => {
    const ids = idsKey ? idsKey.split("|") : []
    // Forget files no longer referenced, so a re-add reads afresh.
    setReads((cur) => {
      if ([...cur.keys()].every((id) => ids.includes(id))) return cur
      return new Map([...cur].filter(([id]) => ids.includes(id)))
    })
    for (const id of [...readFor.current.keys()]) if (!ids.includes(id)) readFor.current.delete(id)
    if (!enabled) return
    // Only what this language has not read yet: adding a reference reads
    // that file alone.
    const key = `${projectId}|${lane}`
    for (const id of ids) {
      if (started.current.get(id) === key) continue
      started.current.set(id, key)
      void read(id)
    }
    for (const id of [...started.current.keys()]) if (!ids.includes(id)) started.current.delete(id)
  }, [idsKey, enabled, read, projectId, lane])

  const reload = useCallback((fileId: string) => { void read(fileId) }, [read])
  return { reads, reload }
}
