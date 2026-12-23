// Turns one Aquilla file into the static JSON shapes of the Free Use Bible API
// (bible.helloao.org), which Seed Bible reads. Pure: no database, no request.
//
// The chapter list comes from the SOURCE lines, so a chapter nobody has
// translated yet still exists and opens empty. The words come only from the
// TARGET lines: the source text is often under someone else's licence and is
// never published, not even in place of a missing translation.
import { parseUnitRef } from "../../../src/lib/bible-document/unit-ref"
import { getBookName, isKnownBookCode } from "../../../src/lib/file-labeling/bible-book-names"
import { segmentUsfmForDisplay } from "../../../src/lib/parsers/usfm-display"
import { LICENCES, type LicenceId } from "../../../src/lib/published/licences"

export interface PublishedLine {
  cellId?: string
  ref: string | null
  type: string | null
  paragraphStart: boolean
  /** The translation; blank when the line is not translated. */
  text: string
}

export interface TranslationMeta {
  id: string
  name: string
  shortName: string
  language: string
  languageName: string
  textDirection: "ltr" | "rtl"
  /** Path the API is served under, with no trailing slash: "/sync/published/<token>/api". */
  apiPath: string
  /** Null when the publisher stated none. */
  license: LicenceId | null
  approvedOnly: boolean
  /** The link serves AI text that no person has reviewed. */
  unreviewedAi: boolean
}

type VerseContent = string | { lineBreak: true }
export type ChapterContent =
  | { type: "verse"; number: number; content: VerseContent[] }
  | { type: "heading"; content: string[] }
  | { type: "hebrew_subtitle"; content: string[] }
  | { type: "line_break" }

export interface PublishedChapter { number: number; content: ChapterContent[]; numberOfVerses: number }
export interface PublishedBook { id: string; name: string; chapters: PublishedChapter[] }

/** A line's words without USFM markers. Footnotes are left out. */
export function verseContent(raw: string): VerseContent[] {
  const segments = segmentUsfmForDisplay(raw)
  const out: VerseContent[] = []
  let words = ""
  const flush = () => {
    const text = words.replace(/\s+/g, " ").trim()
    if (text) out.push(text)
    words = ""
  }
  if (!segments) words = raw
  else for (const segment of segments) {
    if (segment.kind === "text") words += segment.text
    else if (segment.kind === "break") { flush(); out.push({ lineBreak: true }) }
  }
  flush()
  // A break with no words on one side of it belongs to the next verse's layout.
  while (out.length > 0 && typeof out[0] !== "string") out.shift()
  while (out.length > 0 && typeof out[out.length - 1] !== "string") out.pop()
  return out
}

const plain = (raw: string) => verseContent(raw).filter((part) => typeof part === "string").join(" ")
const bookOf = (ref: string | null) => /^([1-3]?[A-Za-z]{2,3})(?=[\s:])/.exec(ref ?? "")?.[1].toUpperCase() ?? null

/** Lines in document order → books. Lines with no known book are left out. */
export function buildBooks(lines: readonly PublishedLine[]): PublishedBook[] {
  const books = new Map<string, { title: string; chapters: Map<number, PublishedChapter> }>()
  // A heading with no chapter of its own opens the section that follows it.
  let waiting: ChapterContent[] = []
  for (const line of lines) {
    const { chapter, label, headingMarker } = parseUnitRef(line.ref)
    const code = bookOf(line.ref)
    const isHeading = line.type === "heading" || line.type === "paratext" || headingMarker !== null
    if (isHeading) {
      const text = plain(line.text)
      if (!text) continue
      // Side text with no address: a title page, an introduction.
      if (line.type === "paratext" && headingMarker === null) continue
      const frontMatter = chapter === 0 && !/^(s|ms|mr|r|d|sp|qa)\d*$/.test(headingMarker ?? "")
      if (frontMatter) {
        if (code && isKnownBookCode(code) && headingMarker && /^(h|mt1?)$/.test(headingMarker)) {
          const book = books.get(code) ?? { title: "", chapters: new Map() }
          // \h is the running book name, so it wins over the title page.
          if (headingMarker === "h" || !book.title) book.title = text
          books.set(code, book)
        }
        continue
      }
      waiting.push({ type: headingMarker === "d" ? "hebrew_subtitle" : "heading", content: [text] })
      continue
    }
    const number = Number.parseInt(label, 10)
    if (!code || !isKnownBookCode(code) || !chapter || !Number.isFinite(number)) continue
    const book = books.get(code) ?? { title: "", chapters: new Map<number, PublishedChapter>() }
    books.set(code, book)
    const target = book.chapters.get(chapter) ?? { number: chapter, content: [], numberOfVerses: 0 }
    book.chapters.set(chapter, target)
    target.content.push(...waiting)
    waiting = []
    const content = verseContent(line.text)
    if (content.length === 0) continue
    const last = target.content[target.content.length - 1]
    // A long verse can be several lines in Aquilla that share one address.
    if (last?.type === "verse" && last.number === number) {
      last.content.push(...content)
      continue
    }
    if (line.paragraphStart && last?.type === "verse") target.content.push({ type: "line_break" })
    target.content.push({ type: "verse", number, content })
    target.numberOfVerses++
  }
  return [...books]
    .filter(([, book]) => book.chapters.size > 0)
    .map(([id, book]) => ({
      id,
      name: book.title || getBookName(id) || id,
      chapters: [...book.chapters.values()].sort((a, b) => a.number - b.number),
    }))
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const versesIn = (book: PublishedBook) => sum(book.chapters.map((chapter) => chapter.numberOfVerses))
const chapterLink = (meta: TranslationMeta, book: string, chapter: number) =>
  `${meta.apiPath}/${meta.id}/${book}/${chapter}.json`

function notice(meta: TranslationMeta): string {
  return [
    meta.approvedOnly ? "Shows approved verses only." : "Draft translation shared for review.",
    ...(meta.unreviewedAi ? ["Includes AI text that no person has reviewed."] : []),
    ...(meta.license ? [`License: ${LICENCES[meta.license].name}.`] : []),
  ].join(" ")
}

function translationJson(meta: TranslationMeta, books: readonly PublishedBook[]) {
  return {
    id: meta.id,
    name: meta.name,
    englishName: meta.name,
    shortName: meta.shortName,
    language: meta.language,
    languageName: meta.languageName,
    languageEnglishName: meta.languageName,
    textDirection: meta.textDirection,
    website: "https://aquilla.app",
    // Blank unless the publisher chose a licence; none is ever inferred.
    licenseUrl: meta.license ? LICENCES[meta.license].url : "",
    licenseNotice: notice(meta),
    availableFormats: ["json"],
    listOfBooksApiLink: `${meta.apiPath}/${meta.id}/books.json`,
    numberOfBooks: books.length,
    totalNumberOfChapters: sum(books.map((book) => book.chapters.length)),
    totalNumberOfVerses: sum(books.map(versesIn)),
  }
}

function bookJson(meta: TranslationMeta, book: PublishedBook, order: number) {
  const first = book.chapters[0].number
  const last = book.chapters[book.chapters.length - 1].number
  return {
    id: book.id,
    name: book.name,
    commonName: book.name,
    title: book.name,
    order,
    numberOfChapters: book.chapters.length,
    firstChapterNumber: first,
    firstChapterApiLink: chapterLink(meta, book.id, first),
    lastChapterNumber: last,
    lastChapterApiLink: chapterLink(meta, book.id, last),
    totalNumberOfVerses: versesIn(book),
  }
}

/** GET available_translations.json */
export function availableTranslations(meta: TranslationMeta, books: readonly PublishedBook[]) {
  return { translations: [translationJson(meta, books)] }
}

/** GET <id>/books.json */
export function booksResponse(meta: TranslationMeta, books: readonly PublishedBook[]) {
  return { translation: translationJson(meta, books), books: books.map((book, i) => bookJson(meta, book, i + 1)) }
}

/** GET <id>/<BOOK>/<chapter>.json, or null when there is no such chapter. */
export function chapterResponse(
  meta: TranslationMeta, books: readonly PublishedBook[], bookId: string, number: number,
) {
  const reading = books.flatMap((book, order) => book.chapters.map((chapter) => ({ book, order, chapter })))
  const at = reading.findIndex((entry) => entry.book.id === bookId && entry.chapter.number === number)
  if (at < 0) return null
  const { book, order, chapter } = reading[at]
  const link = (entry: (typeof reading)[number] | undefined) =>
    entry ? chapterLink(meta, entry.book.id, entry.chapter.number) : null
  const next = link(reading[at + 1])
  const previous = link(reading[at - 1])
  return {
    translation: translationJson(meta, books),
    book: bookJson(meta, book, order + 1),
    thisChapterLink: chapterLink(meta, book.id, number),
    thisChapterAudioLinks: {},
    nextChapterApiLink: next,
    nextChapterAudioLinks: next ? {} : null,
    previousChapterApiLink: previous,
    previousChapterAudioLinks: previous ? {} : null,
    numberOfVerses: chapter.numberOfVerses,
    chapter: { number: chapter.number, content: chapter.content, footnotes: [] },
  }
}
