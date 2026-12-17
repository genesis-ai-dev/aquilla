// Area 9: reading a translation file on the phone and matching it to a file's lines by chapter and verse.
// USFM (\c and \v markers) and plain text ("1:1 words" or "1 words" under a chapter number) are read here; the
// specialist formats (Word, subtitles, IDML, OBS, Door43…) come in on a computer, through the server's importers.

import type { Line } from './types'

export type ReadVerse = { chapter: number; verse: number; text: string }
export type ReadFile = { verses: ReadVerse[]; book?: string; format: 'usfm' | 'text' }

/** Strips USFM character markers (\w word|lemma\w*, \nd LORD\nd*, footnotes) and keeps the words. */
function usfmWords(raw: string): string {
  return raw
    .replace(/\\f\s.*?\\f\*/g, '')
    .replace(/\\x\s.*?\\x\*/g, '')
    .replace(/\\\+?w\s+([^|\\]*?)(\|[^\\]*)?\\\+?w\*/g, '$1')
    .replace(/\\\+?[a-z]+\d*\*?/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function readUsfm(text: string): ReadFile {
  const verses: ReadVerse[] = []
  let chapter = 0
  let book: string | undefined
  const id = /\\id\s+([A-Z0-9]{3})/.exec(text)
  if (id) book = id[1]
  // Split on \c and \v, keeping each marker with its number
  const parts = text.split(/(\\c\s+\d+|\\v\s+\d+[a-z]?(?:-\d+)?)/)
  let current: ReadVerse | undefined
  for (const part of parts) {
    const c = /^\\c\s+(\d+)/.exec(part)
    const v = /^\\v\s+(\d+)/.exec(part)
    if (c) {
      chapter = Number(c[1])
      current = undefined
    } else if (v) {
      current = { chapter, verse: Number(v[1]), text: '' }
      verses.push(current)
    } else if (current) {
      // Paragraph markers between verses belong to the verse before; headings (\s) and the like are dropped
      const words = usfmWords(part.replace(/\\(s\d?|ms\d?|mr|r|d|sp|cl)\s[^\n]*/g, ''))
      current.text = `${current.text} ${words}`.trim()
    }
  }
  return { verses: verses.filter((x) => x.chapter > 0 && x.text), book, format: 'usfm' }
}

export function readPlain(text: string, chapterIfNone = 1): ReadFile {
  const verses: ReadVerse[] = []
  let chapter = chapterIfNone
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const cv = /^(\d+)[:.](\d+)\s+(.+)$/.exec(line)
    const v = /^(\d+)\s+(.+)$/.exec(line)
    const ch = /^(?:chapter|cap[ií]tulo|chapitre)?\s*(\d+)$/i.exec(line)
    if (cv) verses.push({ chapter: Number(cv[1]), verse: Number(cv[2]), text: cv[3]!.trim() })
    else if (ch) chapter = Number(ch[1])
    else if (v) verses.push({ chapter, verse: Number(v[1]), text: v[2]!.trim() })
  }
  return { verses, format: 'text' }
}

export function readTranslation(fileName: string, text: string): ReadFile {
  return /\\(id|c|v)\s/.test(text) || /\.(usfm|sfm)$/i.test(fileName) ? readUsfm(text) : readPlain(text)
}

export type Match = { line: Line; chapter: number; text: string; kind: 'new' | 'different' | 'same'; validated: boolean }
export type Matched = { matches: Match[]; notInFile: Line[]; noLine: ReadVerse[] }

/** Lines of one file, as (chapter number, line) pairs. */
export function matchTranslation(read: ReadFile, chapters: { number: number; lines: Line[] }[], validated: (l: Line) => boolean): Matched {
  const byKey = new Map<string, ReadVerse>()
  for (const v of read.verses) byKey.set(`${v.chapter}:${v.verse}`, v)
  const used = new Set<string>()
  const matches: Match[] = []
  const notInFile: Line[] = []
  for (const ch of chapters)
    for (const line of ch.lines) {
      if (line.kind !== 'verse' || line.verse === undefined) continue
      const key = `${ch.number}:${line.verse}`
      const v = byKey.get(key)
      if (!v) {
        notInFile.push(line)
        continue
      }
      used.add(key)
      const same = v.text.trim() === line.target.trim()
      matches.push({ line, chapter: ch.number, text: v.text, kind: !line.target.trim() ? 'new' : same ? 'same' : 'different', validated: validated(line) })
    }
  const noLine = read.verses.filter((v) => !used.has(`${v.chapter}:${v.verse}`))
  return { matches, notInFile, noLine }
}

/** What is ticked at first (q226): new lines and changed unvalidated ones; a validated line keeps its words. */
export function tickedAtFirst(m: Match) {
  return m.kind === 'new' || (m.kind === 'different' && !m.validated)
}
