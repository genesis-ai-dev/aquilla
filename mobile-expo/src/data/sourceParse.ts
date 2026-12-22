// New source text on a phone, read by the website's own importers (Dec 16, computer-only items): the same parsers the
// website's Import dialog runs (src/lib/import.ts parseFile → src/lib/parsers/parse-text-formats.ts parseTextFormat,
// the Word reader docxPartsToStrings, the Paratext project assembler), so a file imported on the phone becomes the same
// lines a computer would make: section headings and titles kept as their own lines, Word's paragraphs and footnotes,
// subtitle timings and who speaks. The lines then go to the server as the website's cells (importCells below), with
// the website's import metadata on each.
//
// The phone unzips with JSZip (data/zip.ts): the website's zip reader needs the browser's DecompressionStream.

import { assembleParatextProject, type ProjectEntry } from '@/lib/parsers/paratext-project'
import { docxPartsToStrings } from '@/lib/parsers/docx'
import { parseTextFormat, type TextParseFileType } from '@/lib/parsers/parse-text-formats'
import type { TranslatableString } from '@/lib/parsers/core-types'
import { aquillaImportMetadata, normalizeTranslatableStrings } from '@/lib/import/normalized-manifest'
import type { FileType } from '@/lib/parsers/types'
import { readZip } from './zip'

/** One file the import will make. */
export type ParsedSource = {
  name: string
  fileType: FileType
  strings: TranslatableString[]
  /** USFM book code from the file's \id line (or the Paratext book). */
  bookCode?: string
  /** "OT" / "NT" folder, for a Paratext project's books. */
  corpusMarker?: 'OT' | 'NT'
  /**
   * The file as it was picked (or, for one book of several, that book's own USFM), kept on the server as the file's
   * original (PUT …/source), as the website keeps it: "USFM, as uploaded" and the other round trips are made from it.
   */
  original?: Original
}

/** A file's original as the server's source upload takes it: its bytes or text, and its format. */
export type Original = { text?: string; bytes?: Uint8Array; format: string }

/** What the phone can read, by file ending; anything else is said plainly (importProblem). */
const BY_EXTENSION: Record<string, FileType> = {
  usfm: 'usfm',
  sfm: 'usfm',
  txt: 'txt',
  md: 'md',
  markdown: 'md',
  srt: 'srt',
  vtt: 'vtt',
  sbv: 'sbv',
  csv: 'csv',
  tsv: 'tsv',
  json: 'json',
  po: 'po',
  properties: 'properties',
  docx: 'docx',
  zip: 'zip' as FileType,
}

/** Formats the phone leaves to a computer, with why. */
const ON_COMPUTER: Record<string, string> = {
  idml: 'InDesign files (IDML) are read on a computer.',
  pdf: 'PDFs are read on a computer.',
  pptx: 'PowerPoint files are read on a computer.',
  xlsx: 'Excel files are matched to columns on a computer. Save the sheet as CSV to import it here.',
  epub: 'EPUB books are read on a computer.',
  html: 'Web pages are read on a computer.',
  htm: 'Web pages are read on a computer.',
  xlf: 'XLIFF files are read on a computer.',
  xliff: 'XLIFF files are read on a computer.',
  tmx: 'TMX files are read on a computer.',
  usx: 'USX files are read on a computer. Export the book as USFM to import it here.',
  doc: 'Old Word files (.doc) can’t be read. Save it as .docx.',
}

const extOf = (name: string) => (name.split('.').pop() ?? '').toLowerCase()

/** The file type a name says, or undefined when the phone can't read it. */
export function sourceTypeOf(name: string): FileType | undefined {
  return BY_EXTENSION[extOf(name)]
}

/** Why a picked file can't come in on the phone; undefined when it can. */
export function importProblem(name: string): string | undefined {
  const ext = extOf(name)
  if (BY_EXTENSION[ext]) return undefined
  return ON_COMPUTER[ext] ?? `The phone can’t read .${ext || '?'} files. USFM, Word, subtitles, text, Markdown, CSV and Paratext projects come in here.`
}

/** Whether the type is read from bytes (a zip package) rather than text. */
export const readsBytes = (t: FileType | undefined) => t === 'docx' || (t as string) === 'zip'

/**
 * Reads a picked file into the files the import will make (several for a multi-book USFM file or a Paratext project).
 * `text` for text formats, `bytes` for Word and .zip. Throws a plain-words Error when nothing can be read.
 */
export async function parseSource(f: { name: string; text?: string; bytes?: Uint8Array }, o: { excludeFrontMatter?: boolean } = {}): Promise<ParsedSource[]> {
  const type = sourceTypeOf(f.name)
  const problem = importProblem(f.name)
  if (!type || problem) throw new Error(problem ?? 'The phone can’t read this file.')
  let out: ParsedSource[]
  if (type === 'docx') {
    const zip = await readZip(f.bytes ?? new Uint8Array())
    const documentXml = await zip.text('word/document.xml')
    if (documentXml === null) throw new Error('That Word file has no document inside it.')
    const footnotesXml = await zip.text('word/footnotes.xml')
    const stylesXml = await zip.text('word/styles.xml')
    const strings = docxPartsToStrings({ documentXml, ...(footnotesXml !== null ? { footnotesXml } : {}), ...(stylesXml !== null ? { stylesXml } : {}) })
    out = [{ name: baseName(f.name), fileType: 'docx', strings, ...(f.bytes ? { original: { bytes: f.bytes, format: 'docx' } } : {}) }]
  } else if ((type as string) === 'zip') {
    out = await parseParatextZip(f.bytes ?? new Uint8Array(), o)
  } else {
    const text = (f.text ?? '').replace(/^﻿/, '')
    const results = parseTextFormat({ fileType: type as TextParseFileType, text, name: f.name, excludeFrontMatter: o.excludeFrontMatter })
    out = results.map((r) => {
      const book = type === 'usfm' ? bookOf(r.strings) : undefined
      // Each book of a multi-book USFM file keeps its own USFM (its export skeleton); any other file, itself
      const raw = (r as { rawSource?: string }).rawSource
      const original: Original | undefined = type === 'usfm' ? { text: results.length > 1 ? (raw ?? text) : text, format: 'usfm' } : results.length === 1 ? { text, format: type } : undefined
      return { name: results.length > 1 ? r.name : baseName(f.name), fileType: type, strings: r.strings, ...(book ? { bookCode: book } : {}), ...(original ? { original } : {}) }
    })
  }
  out = out.filter((p) => p.strings.length > 0)
  if (!out.length) throw new Error('No lines found in that file.')
  return out
}

/** A Paratext project exported as .zip: its books, named in their own language, in canonical order. */
async function parseParatextZip(bytes: Uint8Array, o: { excludeFrontMatter?: boolean }): Promise<ParsedSource[]> {
  const zip = await readZip(bytes)
  const entries: ProjectEntry[] = zip.names.map((name) => ({ name, text: async () => (await zip.text(name)) ?? '' }))
  const project = await assembleParatextProject(entries)
  if (!project || !project.books.length) {
    // A zip of plain USFM books, with no Settings.xml or BookNames.xml: each book on its own
    const books = zip.names.filter((n) => /\.(u?sfm)$/i.test(n))
    if (!books.length) throw new Error('No Paratext books (.SFM) in that .zip.')
    const out: ParsedSource[] = []
    for (const n of books) out.push(...(await parseSource({ name: n.split('/').pop()!, text: (await zip.text(n)) ?? '' }, o)))
    return out
  }
  return project.books.map((b) => {
    const strings = parseTextFormat({ fileType: 'usfm', text: b.rawSource, name: b.fileName, excludeFrontMatter: o.excludeFrontMatter }).flatMap((r) => r.strings)
    return { name: b.displayName, fileType: 'usfm' as FileType, strings, bookCode: b.bookId, ...(b.corpusMarker ? { corpusMarker: b.corpusMarker } : {}), original: { text: b.rawSource, format: 'usfm' } }
  })
}

function baseName(name: string): string {
  return (name.split('/').pop() ?? name).replace(/\.[^.]+$/, '')
}

/** The book code of USFM lines ("RUT 1:1" → RUT), from the first line that has one. */
function bookOf(strings: TranslatableString[]): string | undefined {
  for (const s of strings) {
    const ref = s.globalReferences?.[0]
    const code = ref?.split(' ')[0]
    if (code && /^[A-Z0-9]{3}$/.test(code)) return code
  }
  return undefined
}

/** Counts for the Check step: lines, headings and titles (kept as their own lines), timed cues, speakers. */
export function parsedCounts(p: ParsedSource) {
  let headings = 0
  let cues = 0
  const speakers = new Set<string>()
  for (const s of p.strings) {
    if (s.type === 'heading' || s.type === 'paratext' || /^(title|section|heading)/i.test(String(s.type ?? ''))) headings++
    if (s.start !== undefined && s.end !== undefined) cues++
    if (s.speaker) speakers.add(s.speaker)
  }
  // A bilingual file (spreadsheet, PO strings) brings its translation column too
  const translations = p.strings.filter((s) => !!s.translated?.trim() || !!s.translatedHtml?.trim()).length
  return { lines: p.strings.length, headings, cues, speakers: speakers.size, translations }
}

/** One cell as the server's source.cell.create takes it (the fields the website's import sends). */
export type ImportCell = {
  value: string
  valueHtml?: string
  type?: string
  canonicalRef?: string
  startMs?: number
  endMs?: number
  paragraphStart?: boolean
  metadata?: Record<string, unknown>
}

/** The new file as the server's file.create takes it. */
export type ImportFile = {
  name: string
  fileType: string
  bookCode?: string
  orderedBy: 'time' | 'sequence'
  corpusMarker?: string
  cells: ImportCell[]
  /** A bilingual file's translations, by line (the website's import commits them with the lines, in the open lane). */
  translations?: { index: number; value: string; valueHtml?: string }[]
  /** Kept on the server as the file's original (ParsedSource.original). */
  original?: Original
}

/**
 * The website's cells for a parsed file (src/lib/import.ts buildBulkCellsWithSpeakers): the website's normalizer gives
 * each line its reference, timing and import record, and who speaks a line becomes its character.
 */
export function importFileOf(p: ParsedSource): ImportFile {
  const normalized = normalizeTranslatableStrings(p.strings, { fileName: p.name, fileType: p.fileType })
  const cells = p.strings.map((str, i): ImportCell => {
    const unit = normalized.units[i]!
    const speaker = str.speaker?.trim()
    const metadata = {
      ...(str.metadata ?? {}),
      ...(speaker ? { cast_name: speaker } : {}),
      aquillaImport: aquillaImportMetadata(normalized, unit),
      ...(str.paragraphStart ? { paragraphStart: true } : {}),
      ...(str.paragraphMarker ? { paragraphMarker: str.paragraphMarker } : {}),
    }
    return {
      value: unit.sourceText,
      ...(unit.sourceHtml ? { valueHtml: unit.sourceHtml } : {}),
      ...(str.type !== undefined ? { type: str.type } : {}),
      ...(unit.canonicalRef ? { canonicalRef: unit.canonicalRef } : {}),
      ...(unit.startMs !== undefined && unit.endMs !== undefined ? { startMs: unit.startMs, endMs: unit.endMs } : {}),
      ...(str.paragraphStart ? { paragraphStart: true } : {}),
      metadata,
    }
  })
  const timed = p.fileType === 'vtt' || p.fileType === 'srt' || p.fileType === 'sbv'
  const translations = p.strings.flatMap((s, index) => (s.translated?.trim() || s.translatedHtml?.trim() ? [{ index, value: s.translated ?? '', ...(s.translatedHtml ? { valueHtml: s.translatedHtml } : {}) }] : []))
  return {
    name: p.name,
    fileType: p.fileType,
    ...(p.bookCode ? { bookCode: p.bookCode } : {}),
    orderedBy: timed ? 'time' : 'sequence',
    ...(p.corpusMarker ? { corpusMarker: p.corpusMarker } : {}),
    cells,
    ...(translations.length ? { translations } : {}),
    ...(p.original ? { original: p.original } : {}),
  }
}

/**
 * Where an import's translations go (the website commits them in the open lane): the project's one translation lane;
 * the default lane when it has none; with several, the one this phone works in (`working`). With several and none
 * known, they are left out rather than put in a language nobody chose.
 */
export function importLaneOf(targets: readonly { id: string }[], working?: string): { laneId?: string; translations?: boolean } {
  if (targets.length === 0) return {}
  if (targets.length === 1) return { laneId: targets[0]!.id }
  if (working && targets.some((t) => t.id === working)) return { laneId: working }
  return { translations: false }
}
