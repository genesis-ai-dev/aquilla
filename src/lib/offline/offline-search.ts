// Project search over the local LiveStore offline copy (desktop app only).
//
// The server answers search from Postgres (sync-worker/src/events/
// search-route.ts). With no network that request fails and Find & Replace
// shows nothing, although every cell is on disk. This answers the same
// questions from the local `cells` table, in the same `SearchPage` shape, so
// useWorkspaceSearch can fall back to it without the panels knowing.
//
// Matching follows the server where it can:
//  - match case / whole word / regexp: the shared `findTextMatches`, the same
//    matcher the server's pattern search uses;
//  - default (no toggles): every word of the query must appear as a whole
//    word, case-insensitively (the server's `plainto_tsquery('simple', …)`).
//    Words in a script the word index cannot search are matched as text, as
//    the server does (`needsSubstringSearch`);
//  - passages: the whole query as one phrase (`phraseto_tsquery`).
// Ranking is simpler than `ts_rank`: more hits first, then document order.
//
// Edits waiting in the offline queue (`event_queue`) are not in `cells` until
// they sync, so they are laid over the rows here, as useCells lays the outbox
// over its reads. Otherwise a cell edited offline would be found by its old
// text, and Replace would build its change from that old text.
//
// Left out, as on the server: parked cells (the flag lives on the source row
// and hides both sides) and empty values. Hidden companion files are dropped
// by the caller (audioCueFileIds in useWorkspaceSearch).

import type { Store } from "@livestore/livestore"
import { tables, type schema } from "./schema"
import type { SearchPage, SearchResult } from "@/lib/sync/search-read-types"
import {
  findTextMatches,
  markedSnippetOfAll,
  needsSubstringSearch,
  type TextMatch,
} from "../../../db/shared/find-pattern"

/** The server's default and cap (DEFAULT_LIMIT / MAX_LIMIT in search-route.ts). */
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 500

export interface OfflineSearchOptions {
  side?: "source" | "target"
  fileId?: string
  limit?: number
  matchCase?: boolean
  wholeWord?: boolean
  useRegexp?: boolean
  /** Match the whole query as one phrase (the passages search). */
  phrase?: boolean
}

interface Row {
  fileId: string
  cellId: string
  side: "source" | "target"
  targetLang: string
  value: string | null
  sequenceIndex: number
  canonicalRef: string | null
  hidden: boolean
}

interface Hit {
  row: Row
  matches: TextMatch[]
}

/** Words of a default search, split the way the server's sanitizer does. */
function queryWords(q: string): string[] {
  return q.split(/[^\p{L}\p{M}\p{N}_]+/u).filter((w) => w.length > 0)
}

function matchRow(value: string, q: string, words: string[], opts: OfflineSearchOptions): TextMatch[] {
  if (opts.matchCase || opts.wholeWord || opts.useRegexp) {
    return findTextMatches(value, q, {
      matchCase: opts.matchCase,
      wholeWord: opts.wholeWord,
      useRegexp: opts.useRegexp,
    })
  }
  if (opts.phrase) {
    const phrase = q.trim()
    return findTextMatches(value, phrase, { wholeWord: !needsSubstringSearch(phrase) })
  }
  const all: TextMatch[] = []
  for (const word of words) {
    const found = findTextMatches(value, word, { wholeWord: !needsSubstringSearch(word) })
    if (found.length === 0) return []
    all.push(...found)
  }
  return all
}

const cellKey = (fileId: string, cellId: string) => `${fileId}\u0000${cellId}`
const laneCellKey = (fileId: string, cellId: string, lane: string) => `${cellKey(fileId, cellId)}\u0000${lane}`

interface QueuedTarget {
  fileId: string
  cellId: string
  targetLang: string
  /** Null when the queued event deletes the translation. */
  value: string | null
}

/**
 * The latest queued translation per (file, cell, lane), oldest first so the
 * last write wins. Failed (refused) events are skipped, as the editor does.
 */
function queuedTargets(store: Store<typeof schema>, projectId: string, fileId?: string): Map<string, QueuedTarget> {
  const where = fileId ? { projectId, fileId } : { projectId }
  const queued = store.query(
    tables.eventQueue.select("id", "fileId", "cellId", "kind", "payload", "status", "createdAt").where(where),
  )
  const ordered = [...queued].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  const out = new Map<string, QueuedTarget>()
  for (const e of ordered) {
    if (e.status === "failed" || !e.fileId || !e.cellId) continue
    const payload = (e.payload ?? {}) as { value?: unknown; targetLang?: unknown }
    const targetLang = typeof payload.targetLang === "string" ? payload.targetLang : ""
    let value: string | null
    if (e.kind === "target.cell.commit" || e.kind === "target.cell.create") {
      if (typeof payload.value !== "string") continue
      value = payload.value
    } else if (e.kind === "target.cell.delete") {
      value = null
    } else {
      continue
    }
    out.set(laneCellKey(e.fileId, e.cellId, targetLang), { fileId: e.fileId, cellId: e.cellId, targetLang, value })
  }
  return out
}

/** The project's rows with queued translations laid over them. */
function rowsWithQueue(stored: ReadonlyArray<Row>, queued: Map<string, QueuedTarget>): Row[] {
  if (queued.size === 0) return [...stored]
  const out: Row[] = []
  const seen = new Set<string>()
  const sourceOf = new Map<string, Row>()
  for (const row of stored) {
    if (row.side === "source") {
      sourceOf.set(cellKey(row.fileId, row.cellId), row)
      out.push(row)
      continue
    }
    const key = laneCellKey(row.fileId, row.cellId, row.targetLang)
    const q = queued.get(key)
    seen.add(key)
    if (!q) out.push(row)
    else if (q.value !== null) out.push({ ...row, value: q.value })
  }
  // A translation first written offline has no stored row yet.
  for (const [key, q] of queued) {
    if (seen.has(key) || q.value === null) continue
    const source = sourceOf.get(cellKey(q.fileId, q.cellId))
    out.push({
      fileId: q.fileId,
      cellId: q.cellId,
      side: "target",
      targetLang: q.targetLang,
      value: q.value,
      sequenceIndex: source?.sequenceIndex ?? 0,
      canonicalRef: null,
      hidden: false,
    })
  }
  return out
}

/**
 * Search one project's offline copy. Returns an empty page for a query with
 * nothing to match (all punctuation, or an invalid regexp), as the server does.
 */
export function searchOfflineProject(
  store: Store<typeof schema>,
  projectId: string,
  q: string,
  opts: OfflineSearchOptions = {},
): SearchPage {
  const limit = Math.min(MAX_LIMIT, Math.max(1, opts.limit ?? DEFAULT_LIMIT))
  const words = queryWords(q)
  const patternMode = opts.matchCase || opts.wholeWord || opts.useRegexp
  if (!patternMode && !opts.phrase && words.length === 0) {
    return { results: [], total: 0, totalIsLowerBound: false }
  }

  const where = opts.fileId ? { projectId, fileId: opts.fileId } : { projectId }
  const stored = store.query(
    tables.cells
      .select("fileId", "cellId", "side", "targetLang", "value", "sequenceIndex", "canonicalRef", "hidden")
      .where(where),
  ) as ReadonlyArray<Row>
  const rows = rowsWithQueue(stored, queuedTargets(store, projectId, opts.fileId))

  // Source rows carry the parked flag, the verse address and the order.
  const sources = new Map<string, Row>()
  const targets = new Map<string, Row>()
  for (const row of rows) {
    const key = cellKey(row.fileId, row.cellId)
    if (row.side === "source") sources.set(key, row)
    else if (!targets.has(key) || (row.value && !targets.get(key)?.value)) targets.set(key, row)
  }

  const hits: Hit[] = []
  for (const row of rows) {
    if (!row.value) continue
    if (opts.side && row.side !== opts.side) continue
    if (sources.get(cellKey(row.fileId, row.cellId))?.hidden) continue
    const matches = matchRow(row.value, q, words, opts)
    if (matches.length > 0) hits.push({ row, matches })
  }

  // Document order: by file, then the source row's place, source before target.
  const order = (h: Hit) => sources.get(cellKey(h.row.fileId, h.row.cellId))?.sequenceIndex ?? h.row.sequenceIndex
  hits.sort((a, b) => {
    if (!patternMode && b.matches.length !== a.matches.length) return b.matches.length - a.matches.length
    if (a.row.fileId !== b.row.fileId) return a.row.fileId < b.row.fileId ? -1 : 1
    const byPlace = order(a) - order(b)
    if (byPlace !== 0) return byPlace
    return a.row.side === b.row.side ? 0 : a.row.side === "source" ? -1 : 1
  })

  const page = hits.slice(0, limit)
  const positions = positionsFor(sources, new Set(page.map((h) => h.row.fileId)))
  const results: SearchResult[] = page.map(({ row, matches }) => {
    const key = cellKey(row.fileId, row.cellId)
    const source = sources.get(key)
    const paired = row.side === "source" ? targets.get(key) : source
    return {
      cellId: row.cellId,
      fileId: row.fileId,
      side: row.side,
      value: row.value ?? "",
      snippet: markedSnippetOfAll(row.value ?? "", matches),
      rank: matches.length,
      pairedValue: paired?.value ?? null,
      canonicalRef: row.canonicalRef ?? source?.canonicalRef ?? null,
      cellType: null,
      placeLabel: null,
      position: positions.get(key) ?? null,
    }
  })
  return { results, total: hits.length, totalIsLowerBound: false }
}

/** 1-based place among each file's visible source cells, as the server numbers them. */
function positionsFor(sources: Map<string, Row>, fileIds: Set<string>): Map<string, number> {
  const byFile = new Map<string, Row[]>()
  for (const row of sources.values()) {
    if (row.hidden || !fileIds.has(row.fileId)) continue
    const list = byFile.get(row.fileId)
    if (list) list.push(row)
    else byFile.set(row.fileId, [row])
  }
  const out = new Map<string, number>()
  for (const [fileId, list] of byFile) {
    list.sort((a, b) => a.sequenceIndex - b.sequenceIndex || (a.cellId < b.cellId ? -1 : 1))
    list.forEach((row, i) => out.set(cellKey(fileId, row.cellId), i + 1))
  }
  return out
}
