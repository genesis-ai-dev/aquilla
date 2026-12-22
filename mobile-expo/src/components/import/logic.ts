// Import's rules that need no phone (area 9, as the NitroUI app's screens/io/*): which kinds of import someone may
// start, what a picked text file says, the Review step's counts and filter, Tick all, and for recordings which take
// plays when two land on one line. Tested in tests/importFlow.test.ts.

import { parseScriptureReference } from '@/lib/scripture-reference'
import { readTranslation, type Match, type Matched, type ReadFile } from '../../data/importText'
import { sourceFileOf } from '../../data/server'
import { importFileOf, parseSource, sourceTypeOf, type ImportFile, type ParsedSource } from '../../data/sourceParse'
import { clashes, type RecMatch } from '../../data/importAudio'

export type ImportKind = 'source' | 'translation' | 'recordings'
export type KindChoice = { key: ImportKind; title: string; sub: string; why?: string }

/** The three choices on step What, each with why it can't be used (undefined = it can). */
export function importKinds(o: { sample: boolean; importSourceWhy?: string; editTranslationWhy?: string; canRecord: boolean }): KindChoice[] {
  return [
    { key: 'source', title: 'New source text', sub: 'Adds new files to translate from.', why: o.sample ? 'The sample can’t make new files. Sign in to a server to import source text.' : o.importSourceWhy },
    { key: 'translation', title: 'A translation', sub: 'The translation of a file already in this project.', why: o.editTranslationWhy },
    { key: 'recordings', title: 'Recordings', sub: 'Audio for lines here, matched by file name.', why: o.canRecord ? undefined : 'Adding recordings needs Contributor or above.' },
  ]
}

/** A choice someone can't use is never the one Upload opens: the first allowed one is picked to start with. */
export function chosenKind(kinds: KindChoice[], kind: ImportKind): KindChoice | undefined {
  return kinds.find((k) => k.key === kind && !k.why) ?? kinds.find((k) => !k.why)
}

export const NO_VERSES = 'No verses found. The phone reads USFM, or plain text like “1:1 words”.'
export const NO_PICKER = 'This phone can’t open its file picker. Paste the text instead.'
const TOO_BIG = 8 * 1024 * 1024

/** What a picked file can't be: undefined when its words came with it. */
export function pickedTextProblem(f: { size: number; text: string }): string | undefined {
  if (f.text) return undefined
  return f.size > TOO_BIG ? 'That file is too big for a phone; import it on a computer.' : 'That isn’t a text file. Word, subtitles and other formats come in on a computer.'
}

/** "GEN" → "Genesis"; a code the phone doesn't know stays as it is. */
export function bookNameOf(code: string): string {
  return parseScriptureReference(`${code} 1:1`)?.bookName ?? code
}

/** The book code someone typed, or undefined when it isn't three letters or numbers. */
export function bookCode(typed: string): string | undefined {
  const code = typed.trim().toUpperCase()
  return /^[A-Z0-9]{3}$/.test(code) ? code : undefined
}

/** The name a new source file gets: the file's name without its ending, or the book's name for pasted text. */
export function sourceFileName(fileName: string, book: string): string {
  return fileName === PASTED ? bookNameOf(book) : fileName.replace(/\.[^.]+$/, '')
}

export const PASTED = 'Pasted text'

export function counts(m: Matched) {
  return {
    new: m.matches.filter((x) => x.kind === 'new').length,
    different: m.matches.filter((x) => x.kind === 'different').length,
    same: m.matches.filter((x) => x.kind === 'same').length,
  }
}

/** All, or only the lines whose words differ from what's there (To check). */
export function shownMatches(m: Matched, view: 'all' | 'check'): Match[] {
  return view === 'all' ? m.matches : m.matches.filter((x) => x.kind === 'different')
}

/** Tick all ticks every line that would change; with anything ticked it unticks all. */
export function tickAll(m: Matched, ticked: ReadonlySet<string>): Set<string> {
  return ticked.size ? new Set() : new Set(m.matches.filter((x) => x.kind !== 'same').map((x) => x.line.id))
}

/** The word on a Review card: New, Already there, Validated, kept, or Different. */
export function matchWord(m: Match): string {
  return m.kind === 'new' ? 'New' : m.kind === 'same' ? 'Already there' : m.validated ? 'Validated, kept' : 'Different'
}

/** Which recording plays on each line with several: a choice already made stays while it is still on that line. */
export function playsAfter(matches: RecMatch[], before: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of clashes(matches)) {
    const was = before[c.lineId]
    out[c.lineId] = was !== undefined && c.items.includes(was) ? was : c.plays
  }
  return out
}

/** The order recordings are kept in: a line's other takes first, the one that plays last (keeping a take makes it play). */
export function keepOrder(matches: RecMatch[], plays: Record<string, number>): number[] {
  const placed = matches.map((m, i) => ({ m, i })).filter((x) => x.m.lineId)
  return placed.sort((a, b) => Number(plays[a.m.lineId!] === a.i) - Number(plays[b.m.lineId!] === b.i)).map((x) => x.i)
}

export { plural } from '../../data/words'

// ---- New source text read by the website's importers (Dec 16)

/**
 * What a picked or pasted source became: files read by the website's importers, or verses the phone read from plain
 * "1:1 words" text (or USFM with no \id line), which still need their book named.
 */
export type PickedSource =
  | { kind: 'files'; label: string; size: number; files: ParsedSource[] }
  | { kind: 'verses'; label: string; size: number; read: ReadFile }

/**
 * Reads a source the website's way where the website has an importer. Plain text with verse numbers ("1:1 words")
 * and USFM with no \id line keep the phone's own reader, as before, so the person names the book.
 */
export async function readPickedSource(name: string, f: { text?: string; bytes?: Uint8Array; size: number }): Promise<PickedSource> {
  const text = f.text ?? ''
  const pasted = name === PASTED
  const type = pasted ? (/\\id\s/.test(text) ? 'usfm' : 'txt') : sourceTypeOf(name)
  if ((type === 'usfm' && !/\\id\s/.test(text)) || type === 'txt') {
    const read = readTranslation(pasted ? PASTED : name, text)
    if (read.verses.length) return { kind: 'verses', label: name, size: f.size, read }
  }
  const files = await parseSource({ name: pasted ? `${PASTED}.${type === 'usfm' ? 'usfm' : 'txt'}` : name, text, bytes: f.bytes })
  return { kind: 'files', label: name, size: f.size, files }
}

/** The new files to send: the importers' files as the website's cells, or the phone's verses under the named book. */
export function filesToSend(p: PickedSource, book: string): ImportFile[] {
  if (p.kind === 'files') return p.files.map(importFileOf)
  return [sourceFileOf({ name: sourceFileName(p.label, book), bookCode: book, format: p.read.format, verses: p.read.verses })]
}

/** Lines in all of it, for the Import button. */
export function pickedLines(p: PickedSource): number {
  return p.kind === 'files' ? p.files.reduce((n, f) => n + f.strings.length, 0) : p.read.verses.length
}

/** Plain words for a parsed file's format. */
export function formatName(t: string): string {
  const names: Record<string, string> = { usfm: 'Scripture (USFM)', docx: 'Word document', srt: 'Subtitles (SRT)', vtt: 'Subtitles (WebVTT)', sbv: 'Subtitles (SBV)', txt: 'Plain text', md: 'Markdown', csv: 'Spreadsheet (CSV)', tsv: 'Spreadsheet (TSV)', json: 'JSON', po: 'PO strings', properties: 'Properties strings', obs: 'Open Bible Stories', helloao: 'Published Bible' }
  return names[t] ?? t.toUpperCase()
}

/**
 * The ticked books less those already sent (`sent` of `files`, in order, came in before an import stopped): trying
 * again sends only the rest. A file with no book code can't be matched, so the ticks stay.
 */
export function withoutSent(ticked: ReadonlySet<string>, files: readonly { bookCode?: string }[], sent: number): Set<string> {
  const done = new Set(files.slice(0, sent).map((f) => f.bookCode).filter((c): c is string => !!c))
  return new Set([...ticked].filter((id) => !done.has(id)))
}
