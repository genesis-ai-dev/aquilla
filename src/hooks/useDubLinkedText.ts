// What an open Dub file needs from its Subtitles file: which subtitle lines
// each heard line performs, and those lines' text in the open language.
// (COMEANDSEE slice 1, board 80: Pull linked text and its "pulled from" mark)
//
// Read only while a Dub file is open, and only after the editor's own first
// page (the caller passes `enabled`), so it never competes with opening the
// file. Two reads, both one-shot:
//   - the links, through `useFileCellLinks` against the DUB (the route returns
//     edges from both sides, so the Dub's own id finds every pairing into it);
//   - the Subtitles file's rows, both sides, filtered to the open language —
//     source rows for their film time (the join is in film order), target rows
//     for their text.
// `reload()` re-reads the subtitles (the Pull window does, so its counts are
// never older than the moment it opened). Offline, the read fails and `status`
// says so; nothing is written from a failed read.

import { useCallback, useEffect, useRef, useState } from "react"

import { useFileCellLinks } from "@/hooks/useFileCellLinks"
import type { PullSubtitleLine } from "@/lib/dub/pull-linked-text"
import type { CueLinkIndex } from "@/lib/sync/cell-links-read"
import { fetchAllFileCells } from "@/lib/sync/cells-read"

export type DubLinkedStatus = "idle" | "loading" | "ready" | "error"

export interface UseDubLinkedTextArgs {
  projectId: string | null
  /** The open Dub file, or null when the open file is not a Dub. */
  dubFileId: string | null
  /** The Dub's Subtitles file (its anchor). */
  subtitlesFileId: string | null
  /** The open language (the workspace's `activeLane`). */
  lane: string
  /** False until the editor's first page has painted. */
  enabled: boolean
  getToken: (fileId: string) => Promise<string | null>
}

export interface UseDubLinkedTextResult {
  links: CueLinkIndex
  linksLoaded: boolean
  /** The pairings could not be read (offline, or refused). */
  linksError: boolean
  subtitles: ReadonlyMap<string, PullSubtitleLine>
  status: DubLinkedStatus
  reload(): Promise<ReadonlyMap<string, PullSubtitleLine> | null>
}

const EMPTY: ReadonlyMap<string, PullSubtitleLine> = new Map()

export function useDubLinkedText({
  projectId,
  dubFileId,
  subtitlesFileId,
  lane,
  enabled,
  getToken,
}: UseDubLinkedTextArgs): UseDubLinkedTextResult {
  const active = enabled && Boolean(projectId && dubFileId && subtitlesFileId)
  const { index: links, hasLoaded: linksLoaded, error: linksReadError } = useFileCellLinks({
    projectId,
    fileId: active ? dubFileId : null,
  })
  const [subtitles, setSubtitles] = useState<ReadonlyMap<string, PullSubtitleLine>>(EMPTY)
  const [status, setStatus] = useState<DubLinkedStatus>("idle")
  const generationRef = useRef(0)
  // The caller builds `getToken` inline; key the read on the ids alone.
  const getTokenRef = useRef(getToken)
  getTokenRef.current = getToken

  const read = useCallback(async (): Promise<ReadonlyMap<string, PullSubtitleLine> | null> => {
    const generation = ++generationRef.current
    if (!active || !projectId || !subtitlesFileId) {
      setSubtitles(EMPTY)
      setStatus("idle")
      return null
    }
    setStatus("loading")
    try {
      const token = await getTokenRef.current(subtitlesFileId)
      if (!token) throw new Error("No read token for the subtitles file")
      const rows = await fetchAllFileCells(projectId, subtitlesFileId, token, undefined, lane || undefined)
      if (generation !== generationRef.current) return null
      const byId = new Map<string, PullSubtitleLine>()
      for (const row of rows) {
        const line = byId.get(row.cellId) ?? { id: row.cellId, translated: "" }
        if (row.side === "source") {
          if (typeof row.startMs === "number") line.startTime = row.startMs / 1000
        } else if ((row.targetLang ?? "") === lane) {
          line.translated = row.value
        }
        byId.set(row.cellId, line)
      }
      setSubtitles(byId)
      setStatus("ready")
      return byId
    } catch (cause) {
      if (generation !== generationRef.current) return null
      console.warn("[dub] couldn't read the linked subtitles", cause)
      setStatus("error")
      return null
    }
  }, [active, projectId, subtitlesFileId, lane])

  useEffect(() => {
    void read()
  }, [read])

  return { links, linksLoaded, linksError: Boolean(linksReadError), subtitles, status, reload: read }
}
