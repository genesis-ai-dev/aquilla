// A published Bible as new source text (Dec 16, computer-only item), the website's "Bible API" importer
// (src/lib/import.ts importHelloao): the open translations at bible.helloao.org, the person picks the books, and each
// book becomes its own file named by the book, as the website's per-book split makes them (emitScriptureBooks →
// splitStringsByBook). A few books come down chapter by chapter (a few at a time, each with a time limit), so one
// book never costs the whole translation's download; many books come in the whole-translation request the website
// uses, with a time limit too.

import { getBookName } from '@/lib/file-labeling/bible-book-names'
import { splitStringsByBook } from '@/lib/import/split-by-book'
import { fetchHelloaoBooks, fetchHelloaoChapter, fetchHelloaoComplete, fetchHelloaoTranslations, HelloaoChapterNotFoundError, parseHelloaoChapterStrings, parseHelloaoComplete, type HelloaoBook, type HelloaoTranslation } from '@/lib/parsers/helloao'
import type { TranslatableString } from '@/lib/parsers/core-types'
import { mapLimit, Stopped, timeLimit } from './limit'
import type { FileType } from '@/lib/parsers/types'
import type { ParsedSource } from './sourceParse'

export type { HelloaoBook as BibleBook, HelloaoTranslation as BibleTranslation }

export const bibleTranslations = fetchHelloaoTranslations
export const bibleBooks = (translationId: string) => fetchHelloaoBooks(translationId)

/** Translations matching what someone typed: name, short name, id or language, any case. */
export function filterTranslations(all: HelloaoTranslation[], typed: string): HelloaoTranslation[] {
  const q = typed.trim().toLowerCase()
  if (!q) return all
  return all.filter((t) => [t.name, t.englishName, t.shortName, t.id, t.language, t.languageName, t.languageEnglishName].some((x) => x?.toLowerCase().includes(q)))
}

/** The Old and New Testament books of a list, by the website's canonical order (MAT is the first NT book). */
export function testamentOf(b: Pick<HelloaoBook, 'order'>): 'OT' | 'NT' | undefined {
  if (b.order >= 1 && b.order <= 39) return 'OT'
  if (b.order >= 40 && b.order <= 66) return 'NT'
  return undefined
}

/** Up to this many chapters come down one by one; more come in the whole translation's one request. */
export const CHAPTERS_ONE_BY_ONE = 160
const CHAPTER_TIMEOUT_MS = 30_000
const WHOLE_TIMEOUT_MS = 180_000

/** The chapters to fetch one by one (book order, then chapter), or undefined when the whole translation is cheaper. */
export function chapterPlan(chosen: ReadonlySet<string>, all: readonly Pick<HelloaoBook, 'id' | 'order' | 'numberOfChapters'>[] | undefined): { book: string; chapter: number }[] | undefined {
  if (!all?.length) return undefined
  const picked = [...all].filter((b) => chosen.has(b.id)).sort((a, b) => a.order - b.order)
  if (picked.length !== chosen.size) return undefined
  const total = picked.reduce((n, b) => n + b.numberOfChapters, 0)
  if (total === 0 || total > CHAPTERS_ONE_BY_ONE) return undefined
  return picked.flatMap((b) => Array.from({ length: b.numberOfChapters }, (_, i) => ({ book: b.id, chapter: i + 1 })))
}

/**
 * The chosen books' verses: chapter by chapter for a few books (chapterPlan), else the whole translation. `signal`:
 * the person went back (rejects with Stopped).
 */
async function bibleStrings(t: HelloaoTranslation, books: ReadonlySet<string>, o: { all?: readonly HelloaoBook[]; signal?: AbortSignal; onProgress?: (done: number, total: number) => void }): Promise<TranslatableString[]> {
  const plan = chapterPlan(books, o.all)
  if (plan) {
    let done = 0
    const parts = await mapLimit(plan, 4, async ({ book, chapter }) => {
      const lim = timeLimit(CHAPTER_TIMEOUT_MS, o.signal)
      try {
        const r = await fetchHelloaoChapter(t.id, book, chapter, lim.signal)
        o.onProgress?.(++done, plan.length)
        return parseHelloaoChapterStrings(book, r.chapter)
      } catch (e) {
        if (e instanceof HelloaoChapterNotFoundError) return []
        if (o.signal?.aborted) throw new Stopped()
        if (lim.timedOut()) throw new Error('The download took too long. Try again on a better connection.')
        throw e
      } finally {
        lim.done()
      }
    })
    return parts.flat()
  }
  const lim = timeLimit(WHOLE_TIMEOUT_MS, o.signal)
  try {
    return parseHelloaoComplete(await fetchHelloaoComplete(t.id, undefined, lim.signal), books)
  } catch (e) {
    if (o.signal?.aborted) throw new Stopped()
    if (lim.timedOut()) throw new Error('The download took too long. Try again on a better connection.')
    throw e
  } finally {
    lim.done()
  }
}

/** The chosen books as new files, one per book. Throws a plain-words Error when the translation has no verses. */
export async function bibleFiles(t: HelloaoTranslation, books: ReadonlySet<string>, order: Map<string, number>, o: { all?: readonly HelloaoBook[]; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<ParsedSource[]> {
  const strings = await bibleStrings(t, books, o)
  if (!strings.length) throw new Error(`${t.englishName || t.name} has no verses in those books.`)
  const slices = splitStringsByBook(strings)
  const type = 'helloao' as FileType
  if (!slices || slices.length === 1) return [{ name: slices?.[0] ? (getBookName(slices[0].bookCode) ?? slices[0].bookCode) : `${t.englishName || t.name} (${t.id})`, fileType: type, strings, ...(slices?.[0] ? { bookCode: slices[0].bookCode } : {}) }]
  return slices.map((s) => {
    const o = order.get(s.bookCode)
    const testament = o !== undefined ? testamentOf({ order: o }) : undefined
    return { name: getBookName(s.bookCode) ?? s.bookCode, fileType: type, strings: s.strings, bookCode: s.bookCode, ...(testament ? { corpusMarker: testament } : {}) }
  })
}
