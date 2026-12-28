// Parallels a person decided on: the UBS Parallel Passage Database, © 2023
// United Bible Societies, CC BY-SA 4.0 (`../../data/ubs-parallel-passages`).
//
// The list names passages, not verses: "2SA 22:2-3 = PSA 18:2-3". A verse is
// paired with the verses at the same place in the other passage, so verse 2
// goes with verse 2, and a single verse goes with all of the passage it
// quotes ("GEN 2:24 = MRK 10:7-8").

import passages from "../../data/ubs-parallel-passages/passages.json"
import { detectVersifications, parseVerseRef, toOriginalVerses, type VerseRef } from "./versification"

interface Place {
  /** Every passage of the entry, as its verses in the original numbering. */
  entry: string[][]
  passage: number
  position: number
}

let places: Map<string, Place[]> | null = null

function placesByVerse(): Map<string, Place[]> {
  if (places) return places
  places = new Map()
  for (const listed of passages as string[][][]) {
    const entry = listed.map(([ref]) => {
      const parsed = parseVerseRef(ref)
      return parsed ? parsed.verses.map((verse) => `${parsed.book} ${parsed.chapter}:${verse}`) : []
    })
    entry.forEach((verses, passage) => verses.forEach((verse, position) => {
      const list = places!.get(verse)
      if (list) list.push({ entry, passage, position })
      else places!.set(verse, [{ entry, passage, position }])
    }))
  }
  return places
}

/** The verses the list pairs with `verse`, in the list's order. Both in the
 *  original numbering. */
export function listedVerses(verse: string): string[] {
  const out = new Set<string>()
  for (const { entry, passage, position } of placesByVerse().get(verse) ?? []) {
    const own = entry[passage].length
    entry.forEach((other, i) => {
      if (i === passage) return
      const from = Math.floor((position * other.length) / own)
      const to = Math.ceil(((position + 1) * other.length) / own)
      for (const paired of other.slice(from, to)) out.add(paired)
    })
  }
  out.delete(verse)
  return [...out]
}

export interface ListedIndex {
  /** Positions in the corpus of the verses listed as parallel to the verse at
   *  `position`: one group per verse, since two files can hold the same one. */
  listed(position: number): number[][]
}

/** Find a corpus's verses by address, whatever numbering each file uses. */
export function buildListedIndex(
  corpus: readonly { fileId?: string; canonicalRef?: string | null }[],
): ListedIndex {
  const byFile = new Map<string, { position: number; ref: VerseRef }[]>()
  corpus.forEach((cell, position) => {
    const ref = parseVerseRef(cell.canonicalRef)
    if (!ref) return
    const file = cell.fileId ?? ""
    const list = byFile.get(file)
    if (list) list.push({ position, ref })
    else byFile.set(file, [{ position, ref }])
  })
  const versesAt = new Map<number, string[]>()
  const positionsOf = new Map<string, number[]>()
  const project = [...byFile.values()].flat().map(({ ref }) => ref)
  for (const cells of byFile.values()) {
    const own = detectVersifications(cells.map(({ ref }) => ref), project)
    for (const { position, ref } of cells) {
      const scheme = own.get(ref.book) ?? "eng"
      const verses = toOriginalVerses(ref, scheme)
      versesAt.set(position, verses)
      for (const verse of verses) {
        const list = positionsOf.get(verse)
        if (list) list.push(position)
        else positionsOf.set(verse, [position])
      }
    }
  }
  return {
    listed(position) {
      const own = new Set(versesAt.get(position) ?? [])
      const verses = new Set([...own].flatMap(listedVerses))
      return [...verses]
        .filter((verse) => !own.has(verse))
        .map((verse) => positionsOf.get(verse) ?? [])
        .filter((positions) => positions.length > 0)
    },
  }
}
