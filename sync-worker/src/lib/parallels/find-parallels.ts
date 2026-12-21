// AQU-2995 parallel passages: for each of a batch of cells, the other cells
// in the project whose SOURCE says nearly the same thing (Psalm 18 and
// 2 Samuel 22, Kings and Chronicles, the synoptic gospels).
//
// A verse's closest verses are ranked with BM25 over the character n-grams of
// `../text/char-ngrams` (`./rank-related`), so it works the same in a script
// with no spaces between words. The best of them are then measured exactly:
// 1 − normalized edit distance of the normalized texts, the same "87% match"
// the Examples panel shows. One at or above the floor is a near-copy, whose
// translation can be reused; near-copies lead the list.
//
// Most verses have no near-copy, so the rest of the ranking follows them: the
// list is not empty just because nothing repeats word for word.
//
// Indexing the corpus is most of the work (a whole Bible: ~0.4 s), and a
// chapter asks about its verses over several requests, so the index is a value
// (`prepareParallels`) the route keeps between requests. It holds source text
// only; translations are read from the corpus given to each call.
//
// Ahead of both go the verses the UBS Parallel Passage Database pairs with this
// one (`./listed-passages`). It covers Bible books only; everything else, and a
// verse it does not mention, has the text comparison alone.
//
// Pure functions only — no DB, no env. Deterministic: ties keep corpus order.

import { normalizeForNgrams } from "../text/char-ngrams"
import { buildListedIndex, type ListedIndex } from "./listed-passages"
import { buildRelatedIndex, type RelatedIndex } from "./rank-related"

export interface ParallelCorpusCell {
  cellId: string
  fileId?: string
  sourceText: string
  targetText: string
  validated?: boolean
  canonicalRef?: string | null
}

export interface ParallelMatch {
  cellId: string
  fileId: string
  sourceText: string
  targetText: string
  validated: boolean
  /** Verse address of the match (`2SA 22:7`), when its source row has one. */
  canonicalRef: string | null
  /** 1 − normalized edit distance of the two normalized sources. [0, 1].
   *  Measured only where a near-copy is possible; 0 for a verse whose length
   *  or shared wording already rules that out. */
  similarity: number
  /** How much of this verse's distinctive wording the match shares: its BM25
   *  score over the verse's score against itself. [0, 1]. */
  relevance: number
  /** Where the shared wording is in `sourceText`: half-open ranges of its NFC
   *  form, in order. */
  sharedSpans: [number, number][]
  /** The UBS list names it as a parallel. Such a match can read quite
   *  differently (a quotation, another gospel's telling), so `similarity`
   *  still says whether its translation can be reused. */
  listed?: true
}

export interface FindParallelsOptions {
  /** A match at or above this similarity is a near-copy: it leads the list
   *  whatever its rank by shared wording. */
  floor: number
  /** At most this many near-copies per cell, closest first. */
  limit: number
  /** How many further verses per cell, ranked by shared wording. Up to this
   *  many more are added from further down the ranking when they have a
   *  translation and the first ones do not, so a reader who wants only
   *  translated verses still gets this many. */
  related: number
}

export const PARALLEL_DEFAULTS: FindParallelsOptions = { floor: 0.75, limit: 4, related: 5 }

/** A source shorter than this (normalized, without padding) is never matched:
 *  "Amen." and "Selah" repeat everywhere and are not parallel passages. */
export const MIN_PARALLEL_CHARS = 16
/** Edit distance is O(n·m); a very long cell is compared on its head. */
const MAX_COMPARE_CHARS = 600
/** How many verses the ranking by shared wording returns per cell, before the
 *  near-copies among them are set apart. */
const RANKED_POOL = 24
/** At most this many listed verses per cell. Most have one to four. */
const MAX_LISTED = 12
/** A verse sharing less of the wording than this cannot be a near-copy. */
const NEAR_COPY_MIN_RELEVANCE = 0.3

/** A corpus's source side, indexed. Good for any corpus with the same cells
 *  in the same order and the same source text; `findParallels` checks the
 *  first two and builds its own when they do not hold. */
export interface PreparedParallels {
  /** How many cells the corpus it was built from had. */
  corpusSize: number
  /** Per indexed cell: its position in the corpus, its key, and its
   *  normalized source without the padding spaces. */
  positions: Int32Array
  keys: string[]
  texts: string[]
  related: RelatedIndex
  /** Per corpus position, its indexed document. */
  docAt: Map<number, number>
  /** Every corpus position by `cellKey`, short sources included. */
  positionOf: Map<string, number>
  listed: ListedIndex
}

function cellKey(cell: { fileId?: string; cellId: string }): string {
  return `${cell.fileId ?? ""}\0${cell.cellId}`
}

/** Levenshtein distance, two rolling rows. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (a.length > b.length) [a, b] = [b, a]
  const m = a.length
  const n = b.length
  if (m === 0) return n
  let prev = new Uint16Array(m + 1)
  let curr = new Uint16Array(m + 1)
  for (let i = 0; i <= m; i++) prev[i] = i
  for (let j = 1; j <= n; j++) {
    curr[0] = j
    const bj = b.charCodeAt(j - 1)
    for (let i = 1; i <= m; i++) {
      curr[i] = a.charCodeAt(i - 1) === bj
        ? prev[i - 1]
        : 1 + Math.min(prev[i - 1], prev[i], curr[i - 1])
    }
    ;[prev, curr] = [curr, prev]
  }
  return prev[m]
}

export function sourceSimilarity(a: string, b: string): number {
  const x = a.slice(0, MAX_COMPARE_CHARS)
  const y = b.slice(0, MAX_COMPARE_CHARS)
  const longest = Math.max(x.length, y.length)
  if (longest === 0) return 0
  return 1 - editDistance(x, y) / longest
}

export function prepareParallels(corpus: readonly ParallelCorpusCell[]): PreparedParallels {
  const positions: number[] = []
  const keys: string[] = []
  const texts: string[] = []
  const sources: string[] = []
  const docAt = new Map<number, number>()
  const positionOf = new Map<string, number>()
  corpus.forEach((cell, position) => {
    positionOf.set(cellKey(cell), position)
    const text = normalizeForNgrams(cell.sourceText).trim()
    if (text.length < MIN_PARALLEL_CHARS) return
    docAt.set(position, keys.length)
    positions.push(position)
    keys.push(cellKey(cell))
    texts.push(text)
    sources.push(cell.sourceText)
  })
  return {
    corpusSize: corpus.length,
    positions: Int32Array.from(positions),
    keys,
    texts,
    related: buildRelatedIndex(sources),
    docAt,
    positionOf,
    listed: buildListedIndex(corpus),
  }
}

function fits(prepared: PreparedParallels, corpus: readonly ParallelCorpusCell[]): boolean {
  if (prepared.corpusSize !== corpus.length) return false
  for (let i = 0; i < prepared.keys.length; i++) {
    if (cellKey(corpus[prepared.positions[i]]) !== prepared.keys[i]) return false
  }
  return true
}

/**
 * For each requested cell, its parallels in `corpus`: the verses the UBS list
 * pairs with it, then near-copies, closest first, then the verses that share the most distinctive wording.
 *
 * `wanted` names the cells to answer for, as `(fileId, cellId)`; a cell that is
 * not in the corpus gets no entry, and one whose source is too short to compare
 * gets only its listed parallels. A cell is
 * never its own parallel, and neither is the same cell id in another file (a
 * linked project pairs cells across files by id).
 */
export function findParallels(
  corpus: readonly ParallelCorpusCell[],
  wanted: readonly { fileId: string; cellId: string }[],
  options: FindParallelsOptions = PARALLEL_DEFAULTS,
  prepared?: PreparedParallels,
): Map<string, ParallelMatch[]> {
  const out = new Map<string, ParallelMatch[]>()
  if (corpus.length === 0 || wanted.length === 0) return out
  const index = prepared && fits(prepared, corpus) ? prepared : prepareParallels(corpus)
  const cellAt = (doc: number): ParallelCorpusCell => corpus[index.positions[doc]]

  const matchOf = (
    cell: ParallelCorpusCell, similarity: number, relevance: number, sharedSpans: [number, number][],
  ): ParallelMatch => {
    return {
      cellId: cell.cellId,
      fileId: cell.fileId ?? "",
      sourceText: cell.sourceText,
      targetText: cell.targetText,
      validated: cell.validated === true,
      canonicalRef: cell.canonicalRef?.trim() || null,
      similarity: Math.round(similarity * 1000) / 1000,
      relevance,
      sharedSpans,
    }
  }

  for (const want of wanted) {
    const position = index.positionOf.get(cellKey(want))
    if (position === undefined) continue
    const query = corpus[position]
    const queryCellId = query.cellId
    const queryText = normalizeForNgrams(query.sourceText).trim()
    const self = index.docAt.get(position)
    const ranked = self === undefined
      ? []
      : index.related.related(self, RANKED_POOL, (other) => cellAt(other).cellId === queryCellId)
    const rankedBy = new Map(ranked.map((hit) => [hit.doc, hit]))

    // The same verse can be in the project twice; the file that has it
    // translated is shown. A long verse is several cells of one file: all of
    // them are.
    const listed: ParallelMatch[] = []
    const listedDocs = new Set<number>()
    for (const group of index.listed.listed(position)) {
      const others = group.filter((other) => corpus[other].cellId !== queryCellId)
      for (const other of others) {
        const doc = index.docAt.get(other)
        if (doc !== undefined) listedDocs.add(doc)
      }
      const chosen = others.find((other) => corpus[other].targetText.trim() !== "") ?? others[0]
      for (const shown of others) {
        if (corpus[shown].fileId !== corpus[chosen].fileId || listed.length >= MAX_LISTED) continue
        const hit = rankedBy.get(index.docAt.get(shown) ?? -1)
        const similarity = sourceSimilarity(queryText, normalizeForNgrams(corpus[shown].sourceText).trim())
        listed.push({ ...matchOf(corpus[shown], similarity, hit?.relevance ?? 0, hit?.sharedSpans ?? []), listed: true })
      }
    }

    // Edit distance is the expensive step, so it is run only where a
    // near-copy is still possible: lengths close enough to reach the floor,
    // and most of the wording shared.
    const measured = new Map<number, number>()
    const near: [number, number][] = []
    for (const hit of ranked) {
      if (listedDocs.has(hit.doc)) continue
      const otherText = index.texts[hit.doc]
      const longest = Math.max(otherText.length, queryText.length)
      const possible = hit.relevance >= NEAR_COPY_MIN_RELEVANCE
        && Math.abs(otherText.length - queryText.length) / longest <= 1 - options.floor
      const similarity = possible ? sourceSimilarity(queryText, otherText) : 0
      measured.set(hit.doc, similarity)
      if (similarity >= options.floor) near.push([hit.doc, similarity])
    }
    near.sort((x, y) => y[1] - x[1] || x[0] - y[0])
    const nearCopies = new Set(near.map(([doc]) => doc))
    const matches = [...listed, ...near.slice(0, options.limit).map(([doc, similarity]) => {
      const hit = rankedBy.get(doc)
      return matchOf(cellAt(doc), similarity, hit?.relevance ?? 0, hit?.sharedSpans ?? [])
    })]

    let related = 0
    let translated = 0
    for (const hit of ranked) {
      if (related >= options.related && translated >= options.related) break
      if (nearCopies.has(hit.doc) || listedDocs.has(hit.doc)) continue
      const hasTranslation = cellAt(hit.doc).targetText.trim() !== ""
      if (related >= options.related && !hasTranslation) continue
      if (related < options.related) related++
      if (hasTranslation) translated++
      matches.push(matchOf(cellAt(hit.doc), measured.get(hit.doc) ?? 0, hit.relevance, hit.sharedSpans))
    }
    if (matches.length === 0) continue
    out.set(want.cellId, matches)
  }
  return out
}
