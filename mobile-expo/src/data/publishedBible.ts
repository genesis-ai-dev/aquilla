// A published Bible as new source text (Dec 16, computer-only item), the website's "Bible API" importer
// (src/lib/import.ts importHelloao): the open translations at bible.helloao.org, the person picks the books, the whole
// translation comes down in one request (as the website fetches it), and each book becomes its own file named by the
// book, as the website's per-book split makes them (emitScriptureBooks → splitStringsByBook).

import { getBookName } from '@/lib/file-labeling/bible-book-names'
import { splitStringsByBook } from '@/lib/import/split-by-book'
import { fetchHelloaoBooks, fetchHelloaoComplete, fetchHelloaoTranslations, parseHelloaoComplete, type HelloaoBook, type HelloaoTranslation } from '@/lib/parsers/helloao'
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

/** The chosen books as new files, one per book. Throws a plain-words Error when the translation has no verses. */
export async function bibleFiles(t: HelloaoTranslation, books: ReadonlySet<string>, order: Map<string, number>): Promise<ParsedSource[]> {
  const complete = await fetchHelloaoComplete(t.id)
  const strings = parseHelloaoComplete(complete, books)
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
