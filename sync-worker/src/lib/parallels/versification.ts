// Which verse numbering a book of a project uses, and the same verse in the
// original-language (Hebrew and Greek) numbering.
//
// The UBS parallel passages list is in the original numbering. An English or
// Spanish Bible calls its PSA 51:6 "PSA 51:4" and its JOL 3:1 "JOL 2:28", so
// without this most of the Psalms would be looked up one verse off.
//
// A project does not say which numbering it uses, so it is read off the text:
// the last verse of each chapter differs between the schemes.

import data from "../../data/versification/versifications.json"

export type Versification = keyof typeof data

interface Scheme {
  counts: Record<string, number[] | undefined>
  maps: string[][]
}
const SCHEMES = data as Record<Versification, Scheme>
/** On a tie the first wins: most projects are numbered the English way. */
const ORDER: readonly Versification[] = ["eng", "org", "rsc", "rso", "vul", "lxx"]

export interface VerseRef {
  book: string
  chapter: number
  verses: number[]
}

/** `MRK 10:7-8` and `2CH 8:13,16` read as their verses. Null for anything
 *  that does not name a verse (a chapter heading's `GEN 1`, an opaque id). */
export function parseVerseRef(ref: string | null | undefined): VerseRef | null {
  const m = /^([0-9A-Z]{3})\s+(\d+):(\d+(?:\s*[-,]\s*\d+)*)[a-z]?$/i.exec((ref ?? "").trim())
  if (!m) return null
  const verses: number[] = []
  for (const part of m[3].split(",")) {
    const [from, to = from] = part.split("-").map(Number)
    if (to < from || to - from > 200) return null
    for (let v = from; v <= to; v++) verses.push(v)
  }
  return { book: m[1].toUpperCase(), chapter: Number(m[2]), verses }
}

/** Per book, how well each scheme (in `ORDER`) fits the chapters seen. */
function scoreBooks(refs: Iterable<VerseRef>): Map<string, number[]> {
  const last = new Map<string, Map<number, number>>()
  for (const { book, chapter, verses } of refs) {
    let chapters = last.get(book)
    if (!chapters) last.set(book, (chapters = new Map()))
    chapters.set(chapter, Math.max(chapters.get(chapter) ?? 0, ...verses))
  }
  const out = new Map<string, number[]>()
  for (const [book, chapters] of last) {
    out.set(book, ORDER.map((name) => {
      const counts = SCHEMES[name].counts[book]
      let score = 0
      for (const [chapter, verse] of chapters) {
        const count = counts?.[chapter - 1] ?? 0
        // Ending where the scheme ends is evidence for it; running past its
        // end is evidence against. Stopping short is a partial chapter.
        if (verse === count) score++
        else if (verse > count) score--
      }
      return score
    }))
  }
  return out
}

/** The scheme each book of a file follows. A book that fits several follows
 *  the rest of the project (`project`, the file itself included). */
export function detectVersifications(
  file: readonly VerseRef[],
  project: readonly VerseRef[] = file,
): Map<string, Versification> {
  const overall = ORDER.map(() => 0)
  for (const scores of scoreBooks(project).values()) scores.forEach((score, i) => { overall[i] += score })
  const out = new Map<string, Versification>()
  for (const [book, scores] of scoreBooks(file)) {
    let best = 0
    for (let i = 1; i < ORDER.length; i++) {
      if (scores[i] > scores[best] || (scores[i] === scores[best] && overall[i] > overall[best])) best = i
    }
    out.set(book, ORDER[best])
  }
  return out
}

const mappings = new Map<Versification, Map<string, string[]>>()

function mappingOf(name: Versification): Map<string, string[]> {
  const known = mappings.get(name)
  if (known) return known
  const mapping = new Map<string, string[]>()
  for (const [from, to] of SCHEMES[name].maps) {
    const a = parseVerseRef(from)
    const b = parseVerseRef(to)
    if (!a || !b) continue
    a.verses.forEach((verse, i) => {
      const key = `${a.book} ${a.chapter}:${verse}`
      const target = `${b.book} ${b.chapter}:${b.verses[Math.min(i, b.verses.length - 1)]}`
      const list = mapping.get(key)
      if (list) list.push(target)
      else mapping.set(key, [target])
    })
  }
  mappings.set(name, mapping)
  return mapping
}

/** The verses of `ref`, each as `BOOK chapter:verse` in the original numbering. */
export function toOriginalVerses(ref: VerseRef, scheme: Versification): string[] {
  const mapping = mappingOf(scheme)
  return ref.verses.flatMap((verse) => {
    const key = `${ref.book} ${ref.chapter}:${verse}`
    return mapping.get(key) ?? [key]
  })
}
