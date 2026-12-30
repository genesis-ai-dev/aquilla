// AQU-2995: what a verse's parallel passage means for the translator, worked
// out from the two translations. Pure, so every rule is a fast unit test.

import { namedCellRef } from "@/lib/cell-named-ref"
import type { ParallelMatch } from "@/lib/sync/parallels-read"

/**
 * At and above this source similarity another verse is a PARALLEL of this one
 * and is named on the row. Below it the verse is only "similar" and shows in
 * the panel without a button. Same floor the Examples panel calls a match
 * (`TM_MATCH_FLOOR`), as a fraction.
 */
export const PARALLEL_FLOOR = 0.75

/**
 * - `same`     both verses are translated, with the same wording
 * - `reuse`    this verse is empty and its parallel is translated
 * - `differs`  both are translated and the wording differs
 * - `pending`  the parallel is not translated yet
 */
export type ParallelState = "same" | "reuse" | "differs" | "pending"

/** Translation text as compared: no inline tags, one space between words. */
export function comparableTranslation(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/<[^>]*>/g, "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
}

export function parallelState(ownTarget: string | null | undefined, match: Pick<ParallelMatch, "targetText">): ParallelState {
  const own = comparableTranslation(ownTarget)
  const other = comparableTranslation(match.targetText)
  if (!other) return "pending"
  if (!own) return "reuse"
  return own === other ? "same" : "differs"
}

/** Whether the two sources read alike enough for one translation to serve
 *  both. A listed parallel can be a loose quotation, and its translation is
 *  then something to read, not to reuse or to be consistent with. */
export function isNearCopy(match: Pick<ParallelMatch, "similarity">): boolean {
  return match.similarity >= PARALLEL_FLOOR
}

export interface SplitParallels {
  /** Listed by UBS, or at or above the floor, in the server's order. */
  parallels: ParallelMatch[]
  /** The rest, best first. */
  similar: ParallelMatch[]
}

/** How many verses that are not near-copies the panel lists. The server sends
 *  more than this when the closest ones have no translation, so that "only
 *  translated" still has this many to show. */
export const SIMILAR_SHOWN = 5

export function splitParallels(
  matches: readonly ParallelMatch[],
  { translatedOnly = false }: { translatedOnly?: boolean } = {},
): SplitParallels {
  const parallels: ParallelMatch[] = []
  const similar: ParallelMatch[] = []
  for (const match of matches) {
    if (translatedOnly && comparableTranslation(match.targetText) === "") continue
    if (match.listed || isNearCopy(match)) parallels.push(match)
    else if (similar.length < SIMILAR_SHOWN) similar.push(match)
  }
  return { parallels, similar }
}

/**
 * The one parallel a row names on its chip: the closest one, except that a
 * translated parallel beats an untranslated one of any closeness — the chip is
 * there to offer or check a translation, and an empty verse offers nothing.
 * Only near-copies: see `listedParallel` for the others.
 */
export function primaryParallel(matches: readonly ParallelMatch[]): ParallelMatch | null {
  const copies = matches.filter(isNearCopy)
  return copies.find((match) => comparableTranslation(match.targetText) !== "") ?? copies[0] ?? null
}

/** The parallel a row names when none is a near-copy: the first one listed. */
export function listedParallel(matches: readonly ParallelMatch[]): ParallelMatch | null {
  return matches.find((match) => match.listed) ?? null
}

export function similarityPercent(similarity: number): number {
  // Never round a near-copy up to "100%": that number means identical.
  const percent = Math.round(similarity * 100)
  return similarity < 1 && percent === 100 ? 99 : percent
}

/** How a verse is named: its verse address, or else the file it is in. Some
 *  importers store an opaque id as the address; that names nothing. */
export function parallelRefLabel(
  match: Pick<ParallelMatch, "canonicalRef" | "fileId">,
  fileNameFor: (fileId: string) => string | undefined,
  fallback: string,
): string {
  return namedCellRef({ context: match.canonicalRef }) || fileNameFor(match.fileId) || fallback
}

/**
 * Matches that are verses of the open file, with the translation the editor
 * holds for them now. The server's answer is as old as the request; a verse
 * the translator has since typed in would otherwise still read as empty.
 */
export function withLocalTranslations(
  matches: readonly ParallelMatch[],
  openFileId: string,
  localTranslation: (cellId: string) => string | undefined,
): readonly ParallelMatch[] {
  let changed = false
  const next = matches.map((match) => {
    if (match.fileId !== openFileId) return match
    const local = localTranslation(match.cellId)
    if (local === undefined || local === match.targetText) return match
    changed = true
    return { ...match, targetText: local }
  })
  return changed ? next : matches
}

export type PairGroup = "different" | "untranslated" | "consistent"

export interface ParallelPair {
  /** The verse in the open file. */
  cellId: string
  match: ParallelMatch
  state: ParallelState
  group: PairGroup
}

/**
 * Every (verse in the open file, its closest parallel) pair, in file order.
 *
 * When both verses of a pair are in the open file the pair would be found
 * twice, once from each end; it is listed once, from the verse that comes
 * first. A pair with neither side translated has nothing to check and is left
 * out.
 */
export function buildParallelPairs(
  cells: readonly { id: string; fileId: string; translated: string }[],
  parallelsFor: (cellId: string) => readonly ParallelMatch[] | undefined,
): ParallelPair[] {
  const pairs: ParallelPair[] = []
  const listed = new Set<string>()
  for (const cell of cells) {
    const match = primaryParallel(parallelsFor(cell.id) ?? [])
    if (!match) continue
    const key = [`${cell.fileId}\0${cell.id}`, `${match.fileId}\0${match.cellId}`].sort().join("\u0001")
    if (listed.has(key)) continue
    const own = comparableTranslation(cell.translated)
    const state = parallelState(cell.translated, match)
    if (state === "pending" && !own) continue
    listed.add(key)
    pairs.push({
      cellId: cell.id,
      match,
      state,
      group: state === "same" ? "consistent" : state === "differs" ? "different" : "untranslated",
    })
  }
  return pairs
}
