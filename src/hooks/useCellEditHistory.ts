// Phase 2b: cell edit history (legacy CellHistoryEntry projection).
//
// Overlap with useCellHistory: both fetch the same event log via the
// sync-worker, but this hook returns the narrower legacy shape consumed
// by HistoryDrawer (one entry per `*.cell.commit` event, mapped to
// `{timestamp, value, source, author, validated}`). useCellHistory exposes
// the raw event chain for callers that need parent pointers / payloads /
// non-commit kinds. Phase 2c collapses both into one when the audit + drawer
// surfaces have aligned.
//
// Compared to the pre-Phase 2b implementation:
//   - dropped @tanstack/react-query dependency in favor of the Phase 2a
//     pattern (vanilla useState + race-guarded effect)
//   - now goes through `fetchCellHistory` (server returns AD-2-prefixed
//     kinds; we filter to `*.cell.commit` to preserve the old drawer's
//     "value history only" view)

import { useCallback, useEffect, useRef, useState } from "react"
import type { CellHistoryEntry } from "@/lib/parsers/types"
import { fetchCellHistory, HistoryReadError, type HistoryReadFailureKind } from "@/lib/sync/history-read"
import type { CellHistoryEvent } from "@/lib/sync/history-read-types"
import {
  getOutboxRecordsForCell,
  subscribeToOutbox,
  type OutboxRecord,
} from "@/lib/sync/outbox"
import { subscribeToCellHistoryInvalidation } from "@/lib/sync/history-invalidation"
import { computeOnChainSet } from "@/lib/sync/chain"

export interface UseCellEditHistoryOptions {
  enabled: boolean
  /** Project the cell belongs to. New in Phase 2b: server reads need the
   *  projectId for the sync-token / DB scope. Callers wire this from the
   *  active project. */
  projectId: string | null
  fileId: string | null
  cellId: string | null
  /** Server clamps to [1, 200]; default 50. */
  limit?: number
  getTokenForFile: (fileId: string) => Promise<string | null>
  /**
   * AD-2 chain head for this cell (the projection's current `event_id`).
   * Used to mark stale-sibling commits in the returned history. When omitted
   * the drawer falls back to "everything is current" rendering — safer than
   * mis-flagging winning commits as stale.
   */
  currentEventId?: string | null
}

/** AQU-1248: why the last load failed, after fetchCellHistory's retries.
 *  `status` is the HTTP status of a server error, 0 for a network failure. */
export interface CellEditHistoryFailure {
  kind: HistoryReadFailureKind
  status: number
}

export interface UseCellEditHistoryResult {
  history: CellHistoryEntry[]
  isLoading: boolean
  isError: boolean
  /** Set with `isError` when the history read itself failed; null when the
   *  failure had no classification (no sync token, an unparseable reply). */
  failure: CellEditHistoryFailure | null
  revalidate: () => void
}

/** The commit-payload fields history reads. */
type AiCommitPayload = {
  value?: string
  valueHtml?: string
  transcription?: string
  ai_suggestion?: true
  ai_draft?: { interventionId?: string }
  /** AQU-2997: the import that wrote this text validated it as it landed. */
  validatedOnImport?: true
}

function mapEventsToEntries(
  events: CellHistoryEvent[],
  currentEventId: string | null,
): CellHistoryEntry[] {
  // Walk events chronologically. Each commit becomes a history entry; each
  // validate/unvalidate flips the `validated` flag on the entry whose
  // editEventId it references. Server returns newest-first, so we reverse.
  // The on-chain set decides whether each commit is the current chain
  // lineage or a stale branch — the drawer renders stale entries with a
  // distinct visual treatment so the user can find their bumped edit.
  const onChain = computeOnChainSet(events, currentEventId)
  const entries: CellHistoryEntry[] = []
  const indexByCommitId = new Map<string, number>()
  for (const e of [...events].reverse()) {
    if (e.kind === "target.cell.commit" || e.kind === "source.cell.commit") {
      // AQU-646: a source commit on a MEDIA cell carries `transcription` and no
      // `value` — its stored value is the import filename and must not change.
      // Reading `value` alone rendered every transcript correction as a blank
      // history entry.
      const payload = e.payload as AiCommitPayload | null
      const idx = entries.length
      const interventionId = payload?.ai_draft?.interventionId
      entries.push({
        timestamp: new Date(e.serverTs).toISOString(),
        value: payload?.transcription ?? payload?.value ?? "",
        ...(payload?.valueHtml !== undefined ? { valueHtml: payload.valueHtml } : {}),
        // AQU-1656: server entries were always "human" before, so an AI draft
        // lost its AI marker once the outbox acked it.
        source: payload?.ai_suggestion ? "llm" : "human",
        ...(interventionId ? { interventionId } : {}),
        author: e.author,
        // AQU-2997: an import's commit carries its own validation, so there is
        // no `cell.validate` to find. A later unvalidate still clears it below.
        validated: payload?.validatedOnImport === true,
        ...(payload?.validatedOnImport === true ? { validatedOnImport: true } : {}),
        eventId: e.id,
        // `onChain === null` means we couldn't compute (no head id passed) —
        // treat everything as on-chain rather than risk false stale flags.
        isStale: onChain ? !onChain.has(e.id) : false,
      })
      indexByCommitId.set(e.id, idx)
    } else if (e.kind === "cell.validate" || e.kind === "cell.unvalidate") {
      const payload = e.payload as { editEventId?: string } | null
      const targetId = payload?.editEventId
      if (!targetId) continue
      const idx = indexByCommitId.get(targetId)
      if (idx === undefined) continue
      const { validatedOnImport: _fromImport, ...entry } = entries[idx]
      // A person's later decision replaces the import's, so the entry stops
      // saying the import made it.
      entries[idx] = { ...entry, validated: e.kind === "cell.validate" }
    }
  }
  return entries
}

function mapOutboxToEntries(records: OutboxRecord[]): CellHistoryEntry[] {
  const entries: CellHistoryEntry[] = []
  for (const record of records) {
    const event = record.event
    if (event.kind !== "target.cell.commit" && event.kind !== "source.cell.commit") continue
    const payload = event.payload as AiCommitPayload
    const interventionId = payload.ai_draft?.interventionId
    entries.push({
      ...(interventionId ? { interventionId } : {}),
      timestamp: new Date(event.clientTs || record.enqueuedAt).toISOString(),
      // See the projected twin above: a media source commit carries only a
      // transcription.
      value: payload.transcription ?? payload.value ?? "",
      ...(payload.valueHtml !== undefined ? { valueHtml: payload.valueHtml } : {}),
      source: payload.ai_suggestion ? "llm" : "human",
      author: event.author,
      validated: false,
      eventId: event.id,
      isStale: false,
      syncState: record.status === "failed" ? "failed" : "pending",
    })
  }
  return entries
}

function mergeHistoryEntries(
  serverEntries: CellHistoryEntry[],
  localEntries: CellHistoryEntry[],
): CellHistoryEntry[] {
  const serverIds = new Set(serverEntries.flatMap((entry) => entry.eventId ? [entry.eventId] : []))
  return [
    ...serverEntries,
    ...localEntries.filter((entry) => !entry.eventId || !serverIds.has(entry.eventId)),
  ].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
}

export function useCellEditHistory(opts: UseCellEditHistoryOptions): UseCellEditHistoryResult {
  const { enabled, projectId, fileId, cellId, limit, getTokenForFile, currentEventId } = opts

  const [history, setHistory] = useState<CellHistoryEntry[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [isError, setIsError] = useState(false)
  const [failure, setFailure] = useState<CellEditHistoryFailure | null>(null)

  const projectRef = useRef(projectId)
  const fileRef = useRef(fileId)
  const cellRef = useRef(cellId)
  const limitRef = useRef(limit)
  const tokenFetcherRef = useRef(getTokenForFile)
  const enabledRef = useRef(enabled)
  const headRef = useRef(currentEventId ?? null)
  const generationRef = useRef(0)

  projectRef.current = projectId
  fileRef.current = fileId
  cellRef.current = cellId
  limitRef.current = limit
  tokenFetcherRef.current = getTokenForFile
  enabledRef.current = enabled
  headRef.current = currentEventId ?? null

  const doFetch = useCallback(async () => {
    const pid = projectRef.current
    const fid = fileRef.current
    const cid = cellRef.current
    if (!enabledRef.current || !pid || !fid || !cid) {
      setHistory([])
      setIsLoading(false)
      setIsError(false)
      setFailure(null)
      return
    }
    const gen = ++generationRef.current
    setIsLoading(true)
    setIsError(false)
    setFailure(null)
    try {
      // IndexedDB is the local durability point. Show those commits even when
      // auth, network, or server projection is temporarily unavailable.
      const localEntries = mapOutboxToEntries(
        await getOutboxRecordsForCell(pid, fid, cid),
      )
      if (generationRef.current !== gen) return
      // Seed from the outbox so locally durable commits appear before the
      // server read lands — but never *replace* an already-loaded list with
      // the local-only subset. On a refresh (outbox write, or an
      // `event.applied` invalidation) the outbox is usually empty because the
      // commits already flushed, so assigning it blanked the drawer for the
      // duration of the round trip: "No edits yet." flashed, the entry list
      // unmounted, and it remounted with fresh local state — collapsing an
      // expanded intermediate-edits group under the user's cursor.
      setHistory((prev) => (
        prev.length === 0 ? localEntries : mergeHistoryEntries(prev, localEntries)
      ))

      const token = await tokenFetcherRef.current(fid)
      if (!token) {
        if (generationRef.current !== gen) return
        setIsError(true)
        setIsLoading(false)
        return
      }
      const rows = await fetchCellHistory(pid, fid, cid, token, { limit: limitRef.current })
      if (generationRef.current !== gen) return
      setHistory(mergeHistoryEntries(
        mapEventsToEntries(rows, headRef.current),
        localEntries,
      ))
      setIsLoading(false)
    } catch (err) {
      if (generationRef.current !== gen) return
      console.warn("[useCellEditHistory] fetch failed:", err)
      setIsError(true)
      setFailure(err instanceof HistoryReadError ? { kind: err.kind, status: err.status } : null)
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void doFetch()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, fileId, cellId, enabled, limit])

  // Refresh from durable local changes and exact server event.applied frames.
  // Both sources share one timer, coalescing an outbox write + its WS echo.
  // Browser focus/visibility is deliberately not an invalidation source: it
  // caused duplicate, visibly slow reads every time the user switched apps.
  useEffect(() => {
    if (!enabledRef.current || !projectId || !fileId || !cellId) return
    let timer: number | null = null
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        void doFetch()
      }, 75)
    }
    const unsubscribeOutbox = subscribeToOutbox(schedule)
    const unsubscribeServer = subscribeToCellHistoryInvalidation(
      projectId,
      fileId,
      cellId,
      schedule,
    )
    return () => {
      if (timer !== null) window.clearTimeout(timer)
      unsubscribeOutbox()
      unsubscribeServer()
    }
  }, [doFetch, enabled, projectId, fileId, cellId])

  const revalidate = useCallback(() => {
    void doFetch()
  }, [doFetch])

  return { history, isLoading, isError, failure, revalidate }
}
