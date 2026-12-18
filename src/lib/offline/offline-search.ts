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
//  - passages: the query's words in order as one phrase (`phraseto_tsquery`),
//    whatever punctuation or spacing sits between them.
// Ranking is simpler than `ts_rank`: more hits first, then document order.
//
// Edits waiting to sync are not in `cells` yet, so they are laid over the rows
// here, source and target alike, as useCells lays the outbox over its reads.
// They wait in two places: LiveStore's `event_queue` holds the kinds routed to
// it (target commits, validations), and the IndexedDB outbox holds the rest
// (source and file events) plus any target commit made while the store was
// booting, shut down or stalled. The caller reads the outbox (it is async) and
// passes it in `outbox`. Missing either, a cell edited offline would be found
// by its old text, and Replace would build its change from that old text.
//
// Left out, as on the server: parked cells (the flag lives on the source row
// and hides both sides), empty values, and the hidden companion files the
// caller names in `excludeFileIds` (audio cues, timeline content). Those are
// dropped before the page is cut, as the server drops them before its LIMIT.

import type { Store } from "@livestore/livestore"
import { tables, type schema } from "./schema"
import type { SearchPage, SearchResult } from "@/lib/sync/search-read-types"
import {
  compileTextMatcher,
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
  /** Match the query's words as one phrase (the passages search). */
  phrase?: boolean
  /** Files whose cells never count (hidden companion files). */
  excludeFileIds?: ReadonlySet<string>
  /** This project's events still in the IndexedDB outbox, any order. */
  outbox?: ReadonlyArray<PendingEvent>
}

/** An event waiting to sync, from either queue. */
export interface PendingEvent {
  id: string
  fileId?: string | null
  cellId?: string | null
  kind: string
  payload: unknown
  status: string
  /** Wallclock at emit (ms): the order the flushers send in. */
  clientTs: number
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
  /** The translation this hit is paired with, when the search fans out by lane. */
  pairedTarget?: Row | null
}

/** Words of a default search, split the way the server's sanitizer does. */
function queryWords(q: string): string[] {
  return q.split(/[^\p{L}\p{M}\p{N}_]+/u).filter((w) => w.length > 0)
}

type Matcher = (value: string) => TextMatch[]

/**
 * One matcher per search, its patterns compiled once: a project holds tens of
 * thousands of rows, and compiling per row per word stalls the editor. Null
 * when the query has nothing to match.
 */
function compileMatcher(q: string, words: string[], opts: OfflineSearchOptions): Matcher | null {
  if (opts.matchCase || opts.wholeWord || opts.useRegexp) {
    return compileTextMatcher(q, {
      matchCase: opts.matchCase,
      wholeWord: opts.wholeWord,
      useRegexp: opts.useRegexp,
    })
  }
  if (words.length === 0) return null
  if (opts.phrase) {
    const phrase = q.trim()
    // A script the word index cannot search is matched as literal text.
    if (needsSubstringSearch(phrase)) return compileTextMatcher(phrase)
    // Words in order, any run of non-word characters between them, as
    // phraseto_tsquery reads the query. Words hold only \p{L}\p{M}\p{N}_, so
    // they need no escaping.
    return compileTextMatcher(words.join(String.raw`[^\p{L}\p{M}\p{N}_]+`), { useRegexp: true, wholeWord: true })
  }
  const perWord: Matcher[] = []
  for (const word of words) {
    const m = compileTextMatcher(word, { wholeWord: !needsSubstringSearch(word) })
    if (m) perWord.push(m)
  }
  if (perWord.length === 0) return null
  return (value) => {
    const all: TextMatch[] = []
    for (const m of perWord) {
      const found = m(value)
      if (found.length === 0) return []
      all.push(...found)
    }
    return all
  }
}

const cellKey = (fileId: string, cellId: string) => `${fileId}\u0000${cellId}`
const laneCellKey = (fileId: string, cellId: string, lane: string) => `${cellKey(fileId, cellId)}\u0000${lane}`

interface QueuedEdit {
  fileId: string
  cellId: string
  side: "source" | "target"
  /** "" on the source side. */
  targetLang: string
  /** The queued text; undefined when only the parked flag (or nothing) changed. */
  value?: string
  /**
   * The queued event removes the cell (or this translation). A queued
   * `source.cell.restore` clears it again, keeping any edit queued before.
   */
  deleted?: boolean
  /** A source cell created offline: its place in the file and its address. */
  sequenceIndex?: number
  canonicalRef?: string | null
  /** A queued park / unpark of a source cell. */
  hidden?: boolean
}

const rowKey = (side: string, fileId: string, cellId: string, lane: string) =>
  `${side}\u0000${laneCellKey(fileId, cellId, lane)}`

interface Queued {
  /** The latest queued state per (side, file, cell, lane). */
  edits: Map<string, QueuedEdit>
  /** Files a queued `file.delete` removes (and no later `file.restore` puts back). */
  deletedFiles: Set<string>
}

/**
 * Both queues' net effect, in the order the flushers send them (`clientTs`,
 * then id, as `byQueueOrder` in sync-adapter.ts) so the write that lands last
 * wins here too. An event in both (rescued from the store to the outbox) counts
 * once, as the outbox has it. Failed (refused) events are skipped, as the editor does.
 */
function queuedEdits(
  store: Store<typeof schema>,
  projectId: string,
  fileId: string | undefined,
  outbox: ReadonlyArray<PendingEvent>,
): Queued {
  const where = fileId ? { projectId, fileId } : { projectId }
  const queued = store.query(
    tables.eventQueue.select("id", "fileId", "cellId", "kind", "payload", "status", "clientTs").where(where),
  )
  // The outbox copy wins: a rescued event is flushed (and refused) from there.
  const byId = new Map<string, PendingEvent>()
  for (const e of outbox) {
    if (fileId && e.fileId !== fileId) continue
    byId.set(e.id, e)
  }
  for (const e of queued) {
    if (!byId.has(e.id)) byId.set(e.id, { ...e, clientTs: e.clientTs.getTime() })
  }
  const ordered = [...byId.values()].sort(
    (a, b) => a.clientTs - b.clientTs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  const edits = new Map<string, QueuedEdit>()
  const deletedFiles = new Set<string>()
  for (const e of ordered) {
    if (e.status === "failed" || !e.fileId) continue
    // A file removed offline leaves search, as the server leaves out deleted files.
    if (e.kind === "file.delete") {
      deletedFiles.add(e.fileId)
      continue
    }
    if (e.kind === "file.restore") {
      deletedFiles.delete(e.fileId)
      continue
    }
    if (!e.cellId) continue
    const payload = (e.payload ?? {}) as {
      value?: unknown
      targetLang?: unknown
      sequenceIndex?: unknown
      canonicalRef?: unknown
      hidden?: unknown
    }
    const side = e.kind.startsWith("source.") ? "source" : e.kind.startsWith("target.") ? "target" : null
    if (!side) continue
    const targetLang = side === "target" && typeof payload.targetLang === "string" ? payload.targetLang : ""
    const key = rowKey(side, e.fileId, e.cellId, targetLang)
    const prior = edits.get(key)
    const base = { fileId: e.fileId, cellId: e.cellId, side, targetLang } as const
    const verb = e.kind.slice(side.length + 1)
    if (verb === "cell.commit" || verb === "cell.create") {
      if (typeof payload.value !== "string") continue
      edits.set(key, {
        ...prior,
        ...base,
        value: payload.value,
        deleted: false,
        ...(typeof payload.sequenceIndex === "number" ? { sequenceIndex: payload.sequenceIndex } : {}),
        ...(typeof payload.canonicalRef === "string" ? { canonicalRef: payload.canonicalRef } : {}),
      })
    } else if (verb === "cell.delete") {
      // Keep what was queued before: an undo (`source.cell.restore`) puts the
      // cell back as the removal found it.
      edits.set(key, { ...prior, ...base, deleted: true })
    } else if (side === "source" && verb === "cell.restore") {
      if (prior) edits.set(key, { ...prior, deleted: false })
    } else if (side === "source" && verb === "cell.visibility.set" && typeof payload.hidden === "boolean") {
      // Park / unpark changes no text: keep any queued value, else the stored one.
      edits.set(key, { ...prior, ...base, hidden: payload.hidden })
    }
  }
  return { edits, deletedFiles }
}

/** The project's rows with queued edits laid over them. */
function rowsWithQueue(stored: ReadonlyArray<Row>, { edits: queued, deletedFiles }: Queued): Row[] {
  if (queued.size === 0 && deletedFiles.size === 0) return [...stored]
  // A source cell removed offline takes its translations with it, in every
  // lane, as the server's `source.cell.delete` does.
  const removedCells = new Set<string>()
  for (const q of queued.values()) {
    if (q.side === "source" && q.deleted) removedCells.add(cellKey(q.fileId, q.cellId))
  }
  const gone = (fileId: string, cellId: string) =>
    deletedFiles.has(fileId) || removedCells.has(cellKey(fileId, cellId))
  const out: Row[] = []
  const seen = new Set<string>()
  const sourceOf = new Map<string, Row>()
  for (const row of stored) {
    const key = rowKey(row.side, row.fileId, row.cellId, row.side === "source" ? "" : row.targetLang)
    seen.add(key)
    if (gone(row.fileId, row.cellId)) continue
    const q = queued.get(key)
    let next: Row = row
    if (q) {
      if (q.deleted) continue
      next = { ...row }
      if (q.value !== undefined) next.value = q.value
      if (q.hidden !== undefined) next.hidden = q.hidden
    }
    if (next.side === "source") sourceOf.set(cellKey(next.fileId, next.cellId), next)
    out.push(next)
  }
  // A cell (or translation) first written offline has no stored row yet.
  const created = [...queued].filter(
    ([key, q]) => !seen.has(key) && !q.deleted && typeof q.value === "string" && !gone(q.fileId, q.cellId),
  )
  for (const [, q] of created.filter(([, q]) => q.side === "source")) {
    const row: Row = {
      fileId: q.fileId,
      cellId: q.cellId,
      side: "source",
      targetLang: "",
      value: q.value ?? null,
      sequenceIndex: q.sequenceIndex ?? 0,
      canonicalRef: q.canonicalRef ?? null,
      hidden: q.hidden ?? false,
    }
    sourceOf.set(cellKey(q.fileId, q.cellId), row)
    out.push(row)
  }
  for (const [, q] of created.filter(([, q]) => q.side === "target")) {
    const source = sourceOf.get(cellKey(q.fileId, q.cellId))
    out.push({
      fileId: q.fileId,
      cellId: q.cellId,
      side: "target",
      targetLang: q.targetLang,
      value: q.value ?? null,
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
  const matcher = compileMatcher(q, words, opts)
  if (!matcher) return { results: [], total: 0, totalIsLowerBound: false }

  const where = opts.fileId ? { projectId, fileId: opts.fileId } : { projectId }
  const stored = store.query(
    tables.cells
      .select("fileId", "cellId", "side", "targetLang", "value", "sequenceIndex", "canonicalRef", "hidden")
      .where(where),
  ) as ReadonlyArray<Row>
  const excluded = opts.excludeFileIds
  const rows = rowsWithQueue(stored, queuedEdits(store, projectId, opts.fileId, opts.outbox ?? [])).filter(
    (row) => !excluded?.has(row.fileId),
  )

  // Source rows carry the parked flag, the verse address and the order.
  const sources = new Map<string, Row>()
  const targets = new Map<string, Row>()
  const lanesOf = new Map<string, Row[]>()
  for (const row of rows) {
    const key = cellKey(row.fileId, row.cellId)
    if (row.side === "source") {
      sources.set(key, row)
      continue
    }
    if (!targets.has(key) || (row.value && !targets.get(key)?.value)) targets.set(key, row)
    const lanes = lanesOf.get(key)
    if (lanes) lanes.push(row)
    else lanesOf.set(key, [row])
  }

  const hits: Hit[] = []
  for (const row of rows) {
    if (!row.value) continue
    if (opts.side && row.side !== opts.side) continue
    if (sources.get(cellKey(row.fileId, row.cellId))?.hidden) continue
    const matches = matcher(row.value)
    if (matches.length > 0) hits.push({ row, matches })
  }

  // Document order: by the file's place in the project (its id when the local
  // copy has no place for it), then the source row's place, source before target.
  const fileOrder = new Map<string, number>()
  for (const f of store.query(tables.files.select("id", "sequenceIndex").where({ projectId }))) {
    fileOrder.set(f.id, f.sequenceIndex)
  }
  const fileRank = (id: string) => fileOrder.get(id) ?? Number.MAX_SAFE_INTEGER
  const order = (h: Hit) => sources.get(cellKey(h.row.fileId, h.row.cellId))?.sequenceIndex ?? h.row.sequenceIndex
  hits.sort((a, b) => {
    if (!patternMode && b.matches.length !== a.matches.length) return b.matches.length - a.matches.length
    if (a.row.fileId !== b.row.fileId) {
      const byFile = fileRank(a.row.fileId) - fileRank(b.row.fileId)
      if (byFile !== 0) return byFile
      return a.row.fileId < b.row.fileId ? -1 : 1
    }
    const byPlace = order(a) - order(b)
    if (byPlace !== 0) return byPlace
    return a.row.side === b.row.side ? 0 : a.row.side === "source" ? -1 : 1
  })

  // The server's passages search pairs by join, not by subselect: a source hit
  // comes back once per translation of it (one per lane, each with its own
  // pair; once with no pair when there is none), and the count and the limit
  // see every one (queryScopedExactPage). Its text fallback, for scripts the
  // word index cannot search, pairs one translation as the other searches do.
  const fanOut = opts.phrase && !patternMode && !needsSubstringSearch(q.trim())
  const all: Hit[] = fanOut ? hits.flatMap((h) => byLane(h, lanesOf)) : hits
  const page = all.slice(0, limit)
  const positions = positionsFor(sources, new Set(page.map((h) => h.row.fileId)))
  const results: SearchResult[] = page.map(({ row, matches, pairedTarget }) => {
    const key = cellKey(row.fileId, row.cellId)
    const source = sources.get(key)
    const paired = row.side === "source"
      ? (pairedTarget !== undefined ? pairedTarget : targets.get(key))
      : source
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
  return { results, total: all.length, totalIsLowerBound: false }
}

/** One source hit per translation of it, lanes in a stable order. */
function byLane(hit: Hit, lanesOf: Map<string, Row[]>): Hit[] {
  if (hit.row.side !== "source") return [hit]
  const lanes = lanesOf.get(cellKey(hit.row.fileId, hit.row.cellId))
  if (!lanes || lanes.length === 0) return [{ ...hit, pairedTarget: null }]
  return [...lanes]
    .sort((a, b) => (a.targetLang < b.targetLang ? -1 : a.targetLang > b.targetLang ? 1 : 0))
    .map((lane) => ({ ...hit, pairedTarget: lane }))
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
