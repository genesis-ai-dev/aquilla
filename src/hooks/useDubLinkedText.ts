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
//
// COMEANDSEE slice 2 (board 80 I): a third one-shot read, the open Dub's OWN
// target rows in the open language (the same paged read, after first paint),
// kept only for what each line was last pulled with (`pulledText`) →
// `pulled`. A pull, its Undo and Redo patch it locally (`patchPulled`), so the
// mark follows without a re-read; a local patch also outlives a read that
// lands after it. Fallback: an older server sends no `pulledText`, so the map
// stays empty and no "subtitle changed" mark ever shows (exactly slice 1);
// a failed read leaves it empty too. No per-line request.

import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { useFileCellLinks } from "@/hooks/useFileCellLinks"
import { subtitleLinesFromRows, type DubSubtitleLine } from "@/lib/dub/reference-lane"
import { buildCueLinkIndex, EMPTY_CUE_LINK_INDEX, type CueLink, type CueLinkIndex, type CueLinkRejection } from "@/lib/sync/cell-links-read"
import { pairingView } from "@/lib/dub/pairing-view"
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
  /** The stored pairs go reference → open file; false: the other way. New
   *  pairs are written the same way (pairing-view.ts). */
  storedFromReference: boolean
  /** COMEANDSEE batch 1 (D4): the same pairings as rows, the dismissed pairs,
   *  the local paint and a re-read, so the Pairings list works on the Dub. */
  linkRows: readonly CueLink[]
  rejected: readonly CueLinkRejection[]
  setLinkLocally(textCellId: string, cueCellId: string, linked: boolean): void
  refreshLinks(): void
  /** The Subtitles file's lines (batch 1: with their English, end time and
   *  number too, for the reference lane and the Pairings list). */
  subtitles: ReadonlyMap<string, DubSubtitleLine>
  status: DubLinkedStatus
  /** When the last read of the subtitles landed (ms), for the References
   *  panel's "Updated 14:02" (batch 3). Null before the first. */
  readAt: number | null
  /** A re-read (Refresh) is in flight. The last good read stays in use:
   *  `status` stays "ready" and nothing drawn from it goes away. */
  refreshing: boolean
  /** The last re-read of the subtitles or the pairings failed (offline). The
   *  last good read stays in use; the References card says so. */
  refreshFailed: boolean
  reload(): Promise<ReadonlyMap<string, DubSubtitleLine> | null>
  /** Dub line id → what the last pull put there (only lines with a record). */
  pulled: ReadonlyMap<string, string>
  /** Record (text) or clear (null) lines' pull records locally, after a pull, Undo or Redo. */
  patchPulled(entries: ReadonlyArray<{ cellId: string; text: string | null }>): void
}

const EMPTY: ReadonlyMap<string, DubSubtitleLine> = new Map()
const NO_PULLS: ReadonlyMap<string, string> = new Map()

export function useDubLinkedText({
  projectId,
  dubFileId,
  subtitlesFileId,
  lane,
  enabled,
  getToken,
}: UseDubLinkedTextArgs): UseDubLinkedTextResult {
  const active = enabled && Boolean(projectId && dubFileId && subtitlesFileId)
  const {
    hasLoaded: linksLoaded, error: linksReadError,
    rows: allLinkRows, rejected: allRejected, setLinkLocally: setStoredLinkLocally, refresh: refreshLinks,
  } = useFileCellLinks({
    projectId,
    fileId: active ? dubFileId : null,
  })
  // The pairings, the same way: once read for this Dub, a failed re-read keeps
  // them (useFileCellLinks keeps its rows on error) and is reported as a
  // refresh failure rather than as "the pairings could not be read".
  const linksKey = active ? dubFileId : null
  const [linksOkFor, setLinksOkFor] = useState<string | null>(null)
  if (linksKey !== null && linksLoaded && !linksReadError && linksOkFor !== linksKey) setLinksOkFor(linksKey)
  const linksHadGoodRead = linksKey !== null && linksOkFor === linksKey
  const [subtitles, setSubtitles] = useState<ReadonlyMap<string, DubSubtitleLine>>(EMPTY)
  const [status, setStatus] = useState<DubLinkedStatus>("idle")
  const [readAt, setReadAt] = useState<number | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [subtitlesRefreshFailed, setSubtitlesRefreshFailed] = useState(false)
  // Which file and language `subtitles`/`status` describe (Evidence 9j, Dec
  // 14). When the caller switches to another reference, the render that makes
  // the switch still holds the previous reference's lines and "ready" until
  // the new read starts; reported as is, the link step paired the new
  // reference against the OLD one's lines. So what is returned is only what
  // was read for the reference asked for now: otherwise "loading", no lines.
  const [readFor, setReadFor] = useState<string | null>(null)
  // Which file and language the subtitles in state were read for: a read of
  // the same pair again is a REFRESH, and a failed refresh keeps what it had
  // (weak networks: Refresh offline must not wipe the reference row).
  const loadedKeyRef = useRef<string | null>(null)
  const generationRef = useRef(0)
  // The caller builds `getToken` inline; key the read on the ids alone.
  const getTokenRef = useRef(getToken)
  getTokenRef.current = getToken

  const read = useCallback(async (): Promise<ReadonlyMap<string, DubSubtitleLine> | null> => {
    const generation = ++generationRef.current
    if (!active || !projectId || !subtitlesFileId) {
      loadedKeyRef.current = null
      setSubtitles(EMPTY)
      setReadFor(null)
      setStatus("idle")
      setRefreshing(false)
      setSubtitlesRefreshFailed(false)
      return null
    }
    const key = `${subtitlesFileId}|${lane}`
    const isRefresh = loadedKeyRef.current === key
    if (isRefresh) setRefreshing(true)
    else {
      loadedKeyRef.current = null
      setStatus("loading")
      setSubtitlesRefreshFailed(false)
    }
    try {
      const token = await getTokenRef.current(subtitlesFileId)
      if (!token) throw new Error("No read token for the subtitles file")
      const rows = await fetchAllFileCells(projectId, subtitlesFileId, token, undefined, lane || undefined)
      if (generation !== generationRef.current) return null
      const byId = subtitleLinesFromRows(rows, lane)
      loadedKeyRef.current = key
      setSubtitles(byId)
      setReadFor(key)
      setStatus("ready")
      setReadAt(Date.now())
      setRefreshing(false)
      setSubtitlesRefreshFailed(false)
      return byId
    } catch (cause) {
      if (generation !== generationRef.current) return null
      console.warn("[dub] couldn't read the linked subtitles", cause)
      setRefreshing(false)
      if (isRefresh) setSubtitlesRefreshFailed(true)
      else {
        setReadFor(key)
        setStatus("error")
      }
      return null
    }
  }, [active, projectId, subtitlesFileId, lane])

  useEffect(() => {
    void read()
  }, [read])

  const currentKey = active && subtitlesFileId ? `${subtitlesFileId}|${lane}` : null
  const isCurrent = currentKey !== null && readFor === currentKey
  const currentSubtitles = isCurrent ? subtitles : EMPTY
  const currentStatus: DubLinkedStatus = currentKey === null ? "idle" : isCurrent ? status : "loading"

  // ── 80 I: the Dub's own pull records ──
  const [serverPulled, setServerPulled] = useState<ReadonlyMap<string, string>>(NO_PULLS)
  // Local patches since this Dub/lane opened: text = recorded, null = cleared.
  const [localPulled, setLocalPulled] = useState<ReadonlyMap<string, string | null>>(new Map())
  useEffect(() => {
    setServerPulled(NO_PULLS)
    setLocalPulled(new Map())
    if (!active || !projectId || !dubFileId) return
    let cancelled = false
    void (async () => {
      try {
        const token = await getTokenRef.current(dubFileId)
        if (!token) throw new Error("No read token for the dub file")
        const rows = await fetchAllFileCells(projectId, dubFileId, token, "target", lane || undefined)
        if (cancelled) return
        const byId = new Map<string, string>()
        for (const row of rows) {
          if ((row.targetLang ?? "") !== lane) continue
          if (typeof row.pulledText === "string") byId.set(row.cellId, row.pulledText)
        }
        setServerPulled(byId)
      } catch (cause) {
        // No record read = no "subtitle changed" mark (slice 1's behaviour).
        if (!cancelled) console.warn("[dub] couldn't read the dub's pull records", cause)
      }
    })()
    return () => { cancelled = true }
  }, [active, projectId, dubFileId, lane])
  const patchPulled = useCallback((entries: ReadonlyArray<{ cellId: string; text: string | null }>) => {
    if (entries.length === 0) return
    setLocalPulled((cur) => {
      const next = new Map(cur)
      for (const e of entries) next.set(e.cellId, e.text)
      return next
    })
  }, [])
  const pulled = useMemo<ReadonlyMap<string, string>>(() => {
    if (localPulled.size === 0) return serverPulled
    const merged = new Map(serverPulled)
    for (const [cellId, text] of localPulled) {
      if (text === null) merged.delete(cellId)
      else merged.set(cellId, text)
    }
    return merged
  }, [serverPulled, localPulled])

  // Only the pairs between the open file and this reference, read the same
  // way round from either side (pairing-view.ts; review Dec 8).
  const view = useMemo(
    () => dubFileId && subtitlesFileId
      ? pairingView({
          rows: allLinkRows, rejected: allRejected, openFileId: dubFileId, referenceFileId: subtitlesFileId,
          referenceCellIds: new Set(currentSubtitles.keys()),
        })
      : { rows: [], rejected: [], storedFromReference: true },
    [allLinkRows, allRejected, dubFileId, subtitlesFileId, currentSubtitles],
  )
  const linkRows = view.rows
  const rejected = view.rejected
  const storedFromReference = view.storedFromReference
  const links = useMemo(() => (linkRows.length === 0 ? EMPTY_CUE_LINK_INDEX : buildCueLinkIndex(linkRows)), [linkRows])
  const setLinkLocally = useCallback(
    (textCellId: string, cueCellId: string, linked: boolean) =>
      storedFromReference ? setStoredLinkLocally(textCellId, cueCellId, linked) : setStoredLinkLocally(cueCellId, textCellId, linked),
    [storedFromReference, setStoredLinkLocally],
  )

  return {
    storedFromReference,
    links, linksLoaded, linksError: Boolean(linksReadError) && !linksHadGoodRead, linkRows, rejected, setLinkLocally, refreshLinks,
    subtitles: currentSubtitles, status: currentStatus, readAt: isCurrent ? readAt : null,
    refreshing: isCurrent && refreshing,
    refreshFailed: (isCurrent && subtitlesRefreshFailed) || (Boolean(linksReadError) && linksHadGoodRead),
    reload: read, pulled, patchPulled,
  }
}
