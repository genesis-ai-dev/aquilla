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
//    A query with anything in a script the word index cannot search
//    (`needsSubstringSearch`) is a text search instead, as on the server:
//    every space-separated piece must appear as text, and cells holding the
//    whole query come first;
//  - passages: the query's words in order as one phrase (`phraseto_tsquery`),
//    whatever punctuation or spacing sits between them.
// Ranking is simpler than `ts_rank`: more hits first, then the server's tie
// order (file id, place in the file, then chapter and verse of the reference).
//
// Edits waiting to sync are not in `cells` yet, so they are laid over the rows
// (offline-search-queue.ts), source and target alike, as useCells lays the
// outbox over its reads. The caller reads the IndexedDB outbox (it is async)
// and passes it in `outbox`. Missing it, a cell edited offline would be found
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
import { cellKey, queuedEdits, rowsWithQueue, type PendingEvent, type Row } from "./offline-search-queue"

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
  /** Apply the account's cached visibility before matching or pairing. */
  allowedFileIds?: ReadonlySet<string>
  allowedTargetTags?: ReadonlySet<string>
  /** This project's events still in the IndexedDB outbox, any order. */
  outbox?: ReadonlyArray<PendingEvent>
  /**
   * Whether a row in the store's queue, by its `author`, is this account's.
   * The offline store is one per device and survives an account switch, so
   * its queue can hold another account's unsent edits, and the queue records
   * no account, only the author name (search-fallback.ts decides from it).
   * Unset lays every queued row. The outbox needs no such test: the caller
   * reads it for one account.
   */
  isOwnAuthor?: (author: string) => boolean
}

export type { PendingEvent }

interface Hit {
  row: Row
  matches: TextMatch[]
  /** The translation this hit is paired with, when the search fans out by lane. */
  pairedTarget?: Row | null
  /** A text search of several pieces: the cell holds the whole query as typed. */
  whole?: boolean
  /** Sort keys, worked out once per hit rather than once per comparison. */
  place: number
  chapter?: number
  verse?: number
}

/** Words of a default search, split the way the server's sanitizer does. */
function queryWords(q: string): string[] {
  return q.split(/[^\p{L}\p{M}\p{N}_]+/u).filter((w) => w.length > 0)
}

/**
 * The server answers nothing to a default or passages search made only of
 * the words AND, OR, NOT and NEAR, after dropping `"()*:+-`
 * (`sanitizeFtsQuery` / `sanitizeFtsExactPhrase` in scoped-search.ts gate the
 * query this way before any other path). Otherwise it searches the text as
 * typed, those words included.
 */
function onlyReservedWords(q: string): boolean {
  const reserved = new Set(["and", "or", "not", "near"])
  return q.replace(/["()*:+-]/g, " ").split(/\s+/).every((t) => t === "" || reserved.has(t.toLowerCase()))
}

/** The server's cap on the pieces of a text search (MAX_TEXT_TERMS in scoped-search.ts). */
const MAX_TEXT_TERMS = 16

/**
 * The pieces of a text search: what was typed between spaces, repeats
 * dropped, as the server's `textSearchTerms` reads a query in a script the
 * word index cannot search. Punctuation stays inside a piece.
 */
function textSearchTerms(q: string): string[] {
  const trimmed = q.trim()
  if (trimmed === "") return []
  return [...new Set(trimmed.split(/\s+/))].slice(0, MAX_TEXT_TERMS)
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
  // The server sends the WHOLE query to its text search when any of it is in
  // such a script (queryScopedSearchPage): every space-separated piece, Latin
  // ones too, is then matched as text, not as a word.
  const substring = needsSubstringSearch(q)
  const pieces = substring ? textSearchTerms(q) : words
  const perWord: Matcher[] = []
  for (const piece of pieces) {
    const m = compileTextMatcher(piece, { wholeWord: !substring })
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


/**
 * Chapter and verse of a reference (`2KI 12:13` → [12, 13]), as the server's
 * REF_CHAPTER_SQL / REF_VERSE_SQL read it; null for a bare book code or none.
 */
function chapterVerse(ref: string | null | undefined): [number, number] | null {
  const m = ref ? /(\d{1,6}):(\d{1,6})/.exec(ref) : null
  return m ? [Number(m[1]), Number(m[2])] : null
}

/** Nulls last, as `NULLS LAST` sorts them. */
function compareNullable(a: number | undefined, b: number | undefined): number {
  if (a === b) return 0
  if (a === undefined) return 1
  if (b === undefined) return -1
  return a - b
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
  const matcher = patternMode || !onlyReservedWords(q) ? compileMatcher(q, words, opts) : null
  if (!matcher) return { results: [], total: 0, totalIsLowerBound: false }

  const where = opts.fileId ? { projectId, fileId: opts.fileId } : { projectId }
  const stored = store.query(
    tables.cells
      .select("fileId", "cellId", "side", "targetLang", "value", "sequenceIndex", "canonicalRef", "hidden")
      .where(where),
  ) as ReadonlyArray<Row>
  const excluded = opts.excludeFileIds
  const rows = rowsWithQueue(stored, queuedEdits(store, projectId, opts.fileId, opts.outbox ?? [], opts.isOwnAuthor)).filter(
    (row) => !excluded?.has(row.fileId) &&
      (!opts.allowedFileIds || opts.allowedFileIds.has(row.fileId)) &&
      (row.side === "source" || !opts.allowedTargetTags || opts.allowedTargetTags.has(row.targetLang)),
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

  // The server's text search ranks cells holding the whole query as typed
  // first, when it has several pieces (queryScopedTextPage).
  const textSearch = !patternMode && !opts.phrase && needsSubstringSearch(q)
  const wholeQuery = textSearch && textSearchTerms(q).length > 1 ? q.trim().toLowerCase() : null

  // Hits that rank alike come back in the server's tie order (scoped-search.ts
  // `TIE_ORDER`): by file id, then the source row's place, then chapter and
  // verse of the reference the hit shows (the source row's, else its own),
  // then cell id, source before target, then lane. A project migrated from
  // Codex has the same place on every cell, and its hits would otherwise come
  // back in stored-row order (2 Kings 12:13 before 4:3). The local copy's file
  // `sequenceIndex` is only the files list's order at download, so it is not
  // a key here.
  const hits: Hit[] = []
  for (const row of rows) {
    if (!row.value) continue
    if (opts.side && row.side !== opts.side) continue
    const source = sources.get(cellKey(row.fileId, row.cellId))
    if (source?.hidden) continue
    const matches = matcher(row.value)
    if (matches.length === 0) continue
    const ref = chapterVerse(source?.canonicalRef?.trim() || row.canonicalRef)
    hits.push({
      row,
      matches,
      ...(wholeQuery ? { whole: row.value.toLowerCase().includes(wholeQuery) } : {}),
      place: source?.sequenceIndex ?? row.sequenceIndex,
      ...(ref ? { chapter: ref[0], verse: ref[1] } : {}),
    })
  }

  hits.sort((a, b) => {
    if (a.whole !== b.whole) return a.whole ? -1 : 1
    if (!patternMode && b.matches.length !== a.matches.length) return b.matches.length - a.matches.length
    if (a.row.fileId !== b.row.fileId) return a.row.fileId < b.row.fileId ? -1 : 1
    if (a.place !== b.place) return a.place < b.place ? -1 : 1
    const byRef = compareNullable(a.chapter, b.chapter) || compareNullable(a.verse, b.verse)
    if (byRef !== 0) return byRef
    if (a.row.cellId !== b.row.cellId) return a.row.cellId < b.row.cellId ? -1 : 1
    if (a.row.side !== b.row.side) return a.row.side === "source" ? -1 : 1
    return a.row.targetLang < b.row.targetLang ? -1 : a.row.targetLang > b.row.targetLang ? 1 : 0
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
