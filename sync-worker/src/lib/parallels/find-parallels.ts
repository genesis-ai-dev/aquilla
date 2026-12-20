// AQU-2995 parallel passages: for each of a batch of cells, the other cells
// in the project whose SOURCE says nearly the same thing (Psalm 18 and
// 2 Samuel 22, Kings and Chronicles, the synoptic gospels).
//
// It compares text the way example retrieval does (AD-13): by the character
// n-grams of `../text/char-ngrams`, so it works the same in a script with no
// spaces between words. Branching search answers one verse per request and
// reads the whole corpus to do it; a chapter asks about every verse at once,
// so here the corpus is indexed ONCE and each verse looks itself up:
//
//   1. index every cell's distinct n-grams (n-gram → cells holding it);
//   2. for a verse, count which cells share its n-grams, leaving out the ones
//      that are in a large share of the corpus (" th", "and" are in every cell
//      and say nothing);
//   3. score the few best candidates exactly: 1 − normalized edit distance of
//      the normalized texts, the same "87% match" the Examples panel shows.
//
//
// Near-copies are the ones a translation can be reused for. Most verses have
// none, so each verse also gets the few verses that share the most distinctive
// wording with it, ranked with BM25 (`./rank-related`): the list is then never
// empty just because nothing repeats word for word.
//
// Pure functions only — no DB, no env. Deterministic: ties keep corpus order.

import { forEachNgram, normalizeForNgrams } from "../text/char-ngrams"
import { buildRelatedIndex } from "./rank-related"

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
  /** The words the two sources share, most distinctive first. */
  sharedTerms: string[]
}

export interface FindParallelsOptions {
  /** A match at or above this similarity is a near-copy: it leads the list
   *  whatever its rank by shared wording. */
  floor: number
  /** At most this many near-copies per cell, closest first. */
  limit: number
  /** At most this many further verses per cell, ranked by shared wording. */
  related: number
}

export const PARALLEL_DEFAULTS: FindParallelsOptions = { floor: 0.75, limit: 4, related: 5 }

/** A source shorter than this (normalized, without padding) is never matched:
 *  "Amen." and "Selah" repeat everywhere and are not parallel passages. */
export const MIN_PARALLEL_CHARS = 16
/** Edit distance is O(n·m); a very long cell is compared on its head. */
const MAX_COMPARE_CHARS = 600
/** How many n-gram candidates get the exact comparison. */
const MAX_CANDIDATES = 8
/** How many verses the ranking by shared wording returns per cell, before the
 *  near-copies among them are set apart. */
const RANKED_POOL = 24
/** A verse sharing less of the wording than this cannot be a near-copy. */
const NEAR_COPY_MIN_RELEVANCE = 0.3

interface Indexed {
  cell: ParallelCorpusCell
  /** Normalized text without the padding spaces. */
  text: string
  /** Distinct n-grams. */
  grams: number[]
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

/**
 * For each requested cell, its parallels in `corpus`: near-copies first,
 * closest first, then the verses that share the most distinctive wording.
 *
 * `wanted` names the cells to answer for, as `(fileId, cellId)`; a cell that is
 * not in the corpus, or whose source is too short, gets no entry. A cell is
 * never its own parallel, and neither is the same cell id in another file (a
 * linked project pairs cells across files by id).
 */
export function findParallels(
  corpus: readonly ParallelCorpusCell[],
  wanted: readonly { fileId: string; cellId: string }[],
  options: FindParallelsOptions = PARALLEL_DEFAULTS,
): Map<string, ParallelMatch[]> {
  const out = new Map<string, ParallelMatch[]>()
  if (corpus.length === 0 || wanted.length === 0) return out

  const indexed: Indexed[] = []
  const byKey = new Map<string, number>()
  const postings = new Map<number, number[]>()
  const seen = new Set<number>()
  for (const cell of corpus) {
    const padded = normalizeForNgrams(cell.sourceText)
    const text = padded.trim()
    if (text.length < MIN_PARALLEL_CHARS) continue
    seen.clear()
    forEachNgram(padded, (key) => { seen.add(key) })
    const index = indexed.length
    const grams = [...seen]
    indexed.push({ cell, text, grams })
    byKey.set(cellKey(cell), index)
    for (const key of grams) {
      const list = postings.get(key)
      if (list) list.push(index)
      else postings.set(key, [index])
    }
  }

  const relatedIndex = buildRelatedIndex(indexed.map((entry) => entry.cell.sourceText))
  const toMatch = (index: number, similarity: number, relevance: number, sharedTerms: string[]): ParallelMatch => {
    const { cell } = indexed[index]
    return {
      cellId: cell.cellId,
      fileId: cell.fileId ?? "",
      sourceText: cell.sourceText,
      targetText: cell.targetText,
      validated: cell.validated === true,
      canonicalRef: cell.canonicalRef?.trim() || null,
      similarity: Math.round(similarity * 1000) / 1000,
      relevance,
      sharedTerms,
    }
  }

  const hits = new Map<number, number>()
  for (const want of wanted) {
    const self = byKey.get(cellKey(want))
    if (self === undefined) continue
    const query = indexed[self]

    // Count shared n-grams, skipping the ones that are in a large share of the
    // corpus: they cost the most to walk and tell near-copies apart the least.
    // A verse made only of common n-grams falls back to its rarest few.
    const byRarity = [...query.grams].sort(
      (x, y) => (postings.get(x)?.length ?? 0) - (postings.get(y)?.length ?? 0),
    )
    const commonAbove = Math.max(64, Math.ceil(indexed.length * 0.02))
    const distinctive = byRarity.filter((key) => (postings.get(key)?.length ?? 0) <= commonAbove)
    const probe = distinctive.length >= 6 ? distinctive : byRarity.slice(0, 6)
    hits.clear()
    for (const key of probe) {
      for (const candidate of postings.get(key) ?? []) {
        if (candidate === self) continue
        hits.set(candidate, (hits.get(candidate) ?? 0) + 1)
      }
    }
    const needed = Math.max(2, Math.ceil(probe.length * 0.3))
    const candidates = [...hits]
      .filter(([candidate, count]) => {
        if (count < needed) return false
        const other = indexed[candidate]
        if (other.cell.cellId === query.cell.cellId) return false
        // Lengths too far apart can never reach the floor.
        const longest = Math.max(other.text.length, query.text.length)
        return Math.abs(other.text.length - query.text.length) / longest <= 1 - options.floor
      })
      .sort((x, y) => y[1] - x[1] || x[0] - y[0])
      .slice(0, MAX_CANDIDATES)

    // Rank by shared wording first: it gives every match its relevance and
    // shared words, and it finds near-copies the n-gram probe can miss.
    const sameCell = (other: number) => indexed[other].cell.cellId === query.cell.cellId
    const ranked = relatedIndex.related(self, RANKED_POOL, sameCell)
    const rankedBy = new Map(ranked.map((hit) => [hit.doc, hit]))

    // Edit distance is the expensive step, so it is run only where a
    // near-copy is still possible: lengths close enough to reach the floor,
    // and, for a verse found by shared wording alone, most of it shared.
    const measured = new Map<number, number>()
    const similarityTo = (candidate: number, relevance: number | undefined): number => {
      const known = measured.get(candidate)
      if (known !== undefined) return known
      const other = indexed[candidate]
      const longest = Math.max(other.text.length, query.text.length)
      const lengthsAllow = Math.abs(other.text.length - query.text.length) / longest <= 1 - options.floor
      const possible = lengthsAllow && (relevance === undefined || relevance >= NEAR_COPY_MIN_RELEVANCE)
      const similarity = possible ? sourceSimilarity(query.text, other.text) : 0
      measured.set(candidate, similarity)
      return similarity
    }

    const near: [number, number][] = []
    for (const [candidate] of candidates) {
      const similarity = similarityTo(candidate, undefined)
      if (similarity >= options.floor) near.push([candidate, similarity])
    }
    for (const hit of ranked) {
      if (measured.has(hit.doc)) continue
      const similarity = similarityTo(hit.doc, hit.relevance)
      if (similarity >= options.floor) near.push([hit.doc, similarity])
    }
    near.sort((x, y) => y[1] - x[1] || x[0] - y[0])
    const nearCopies = new Set(near.map(([candidate]) => candidate))
    const matches = near.slice(0, options.limit).map(([candidate, similarity]) => {
      const hit = rankedBy.get(candidate)
      return toMatch(candidate, similarity, hit?.relevance ?? 0, hit?.sharedTerms ?? [])
    })

    let related = 0
    for (const hit of ranked) {
      if (related >= options.related) break
      if (nearCopies.has(hit.doc)) continue
      related++
      matches.push(toMatch(hit.doc, measured.get(hit.doc) ?? 0, hit.relevance, hit.sharedTerms))
    }
    if (matches.length === 0) continue
    out.set(want.cellId, matches)
  }
  return out
}
