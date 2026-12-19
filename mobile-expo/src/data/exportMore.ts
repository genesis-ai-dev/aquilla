// Export's "More formats" (Dec 16, computer-only item): Word, subtitles, Markdown, spreadsheets, XLIFF/TMX and the
// original USFM, made by the SAME exporters the website's Export dialog calls (src/components/ExportDialog.tsx →
// src/lib/export/exporters/*), so a file exported on the phone is the file a computer would give. The phone hands
// them the file's lines as the website's CellData: its own copy of each line (so edits not sent yet are in), plus
// what only the server row carries (timings, formatting, paragraph marks), read fresh when there is a connection.
// The original USFM (translations written back into the uploaded book) is made by the server's own exporter, the
// sync worker's GET /files/:id/source, as the website's "Download <file>" does.
//
// Left on a computer: InDesign (IDML), PowerPoint and the Word file written back into an uploaded .docx (they patch
// the original package with the browser's XML parser), PDF (the browser's print window) and the audio exports.

import type { CellData } from '@/hooks/useCells'
import { exportCsv } from '@/lib/export/exporters/csv'
import { docxFromLinesFiles } from '@/lib/export/exporters/docx-from-lines'
import { exportMarkdownStructured } from '@/lib/export/exporters/markdown'
import { exportPlainTextDump } from '@/lib/export/exporters/plain-text-dump'
import { exportSrt } from '@/lib/export/exporters/srt'
import { exportTmxStructured } from '@/lib/export/exporters/tmx-structured'
import { exportVtt } from '@/lib/export/exporters/vtt'
import { exportXliff12Structured } from '@/lib/export/exporters/xliff12-structured'
import { scopeCellsForExport } from '@/lib/export/validation-scope'
import type { CellRow } from './cells'
import { splitLineId } from './cells'
import type { FileInfo, Line } from './types'
import { lineState } from './types'

export type MoreFormat = 'docx' | 'srt' | 'vtt' | 'md' | 'csv' | 'xlf' | 'tmx' | 'dump' | 'usfm-original'

export type MoreFormatInfo = {
  id: MoreFormat
  name: string
  sub: string
  ext: string
  mime: string
  /** Needs the file's cue timings (subtitles). */
  timed?: boolean
  /** Made by the server (needs a connection whatever the phone holds). */
  server?: boolean
}

export const MORE_FORMATS: MoreFormatInfo[] = [
  { id: 'docx', name: 'Word document', sub: 'Headings, paragraphs and footnotes', ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  { id: 'usfm-original', name: 'USFM, as uploaded', sub: 'The book’s own markup, with the translation in', ext: 'SFM', mime: 'text/plain', server: true },
  { id: 'srt', name: 'Subtitles (SRT)', sub: 'Timed lines for video players', ext: 'srt', mime: 'application/x-subrip', timed: true },
  { id: 'vtt', name: 'Subtitles (WebVTT)', sub: 'Timed lines, with who speaks', ext: 'vtt', mime: 'text/vtt', timed: true },
  { id: 'md', name: 'Markdown', sub: 'Headings and paragraphs as text', ext: 'md', mime: 'text/markdown' },
  { id: 'csv', name: 'Spreadsheet (CSV)', sub: 'Source and translation columns', ext: 'csv', mime: 'text/csv' },
  { id: 'xlf', name: 'XLIFF', sub: 'For translation tools', ext: 'xlf', mime: 'application/xliff+xml' },
  { id: 'tmx', name: 'Translation memory (TMX)', sub: 'Source and translation pairs', ext: 'tmx', mime: 'application/x-tmx+xml' },
  { id: 'dump', name: 'Plain text, translation only', sub: 'Every line’s words, one after another', ext: 'txt', mime: 'text/plain' },
]

/** What stays on a computer, said once under the list. */
export const MORE_ON_COMPUTER = 'InDesign, PowerPoint and PDF files, the audio exports, and Word written back into an uploaded .docx are made on a computer: they need the browser’s print window or XML tools.'

export const moreFormat = (id: MoreFormat) => MORE_FORMATS.find((f) => f.id === id)!

/** A made file: text, or bytes for Word. */
export type MadeFile = { fileName: string; mimeType: string; text?: string; bytes?: Uint8Array }

/**
 * The website's CellData for one file's lines, in order. `rows` are the server's rows for the file (paired source and
 * target), when the phone could read them: they bring timings, formatting and paragraph marks. The phone's own
 * translation always wins (it may hold edits not sent yet); the server's formatting is used only while the words
 * are still the server's.
 */
export function cellsForExport(fileId: string, lines: Line[], rows?: CellRow[]): CellData[] {
  const source = new Map<string, CellRow>()
  const target = new Map<string, CellRow>()
  for (const r of rows ?? []) {
    if (r.side === 'source') source.set(r.cellId, r)
    else {
      const was = target.get(r.cellId)
      if (!was || r.lastEditAt > was.lastEditAt) target.set(r.cellId, r)
    }
  }
  return lines.map((l) => {
    const { cellId } = splitLineId(l.id)
    const s = source.get(cellId)
    const t = target.get(cellId)
    const translated = l.target
    const sameAsServer = !!t && plainOf(t.value) === translated.trim()
    const status: CellData['status'] = translated.trim() === '' ? 'empty' : (sameAsServer ? t!.validated || lineState(l) === 'validated' : lineState(l) === 'validated') ? 'validated' : 'unvalidated'
    const startMs = s?.startMs ?? t?.startMs ?? null
    const endMs = s?.endMs ?? t?.endMs ?? null
    const meta = (s?.metadata ?? t?.metadata ?? undefined) as Record<string, unknown> | undefined
    const marker = s?.metadata?.paragraphMarker
    const label = s?.metadata?.cellLabel
    const ref = s?.canonicalRef ?? t?.canonicalRef ?? ''
    return {
      id: cellId,
      fileId,
      original: l.source,
      originalHtml: s?.valueHtml ?? undefined,
      translated,
      translatedHtml: sameAsServer ? (t!.valueHtml ?? undefined) : undefined,
      context: '',
      group: ref,
      globalReferences: s?.canonicalRef ? [s.canonicalRef] : undefined,
      type: t?.type ?? s?.type ?? (l.kind === 'heading' ? 'heading' : 'verse'),
      status,
      validationStatus: status === 'empty' ? 'empty' : status === 'validated' ? 'full-others' : 'none',
      activeValidators: l.validations.map((v) => v.by),
      validationHistory: [],
      history: [],
      threads: [],
      aiDrafted: l.isAiDraft,
      startTime: startMs != null ? startMs / 1000 : undefined,
      endTime: endMs != null ? endMs / 1000 : undefined,
      sequenceIndex: s?.sequenceIndex ?? undefined,
      metadata: meta ? { ...meta, ...(l.speaker ? { cast_name: l.speaker } : {}) } : l.speaker ? { cast_name: l.speaker } : undefined,
      paragraphStart: s?.metadata?.paragraphStart === true || undefined,
      paragraphMarker: s?.metadata?.paragraphStart === true && typeof marker === 'string' && marker ? marker : undefined,
      ...(typeof label === 'string' && label.trim() ? { cellLabel: label.trim() } : l.label ? { cellLabel: l.label } : {}),
      hidden: l.isHidden || s?.hidden === true ? true : undefined,
    } as CellData
  })
}

function plainOf(value: string): string {
  return value.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim()
}

/** True when some line has a cue timing, so the subtitle formats have something to write. */
export function hasTimings(cells: CellData[]): boolean {
  return cells.some((c) => c.startTime != null && c.endTime != null)
}

export type MoreOptions = {
  /** The file's name for the made file ("Ruth-Spanish"). */
  baseName: string
  fileTitle: string
  file: Pick<FileInfo, 'sourceLanguage' | 'targetLanguage'>
  validatedOnly: boolean
  /** Zips Word's parts (jszip); passed in so the data layer stays testable without the package's quirks. */
  zip: (files: Record<string, string>) => Promise<Uint8Array>
}

/**
 * Makes one file in a phone-made format, through the website's exporter. Throws a plain-words Error when the format
 * can't be made from these lines (no timings for subtitles, an XLIFF file's segment markup).
 */
export async function makeMore(format: Exclude<MoreFormat, 'usfm-original'>, all: CellData[], o: MoreOptions): Promise<MadeFile> {
  const info = moreFormat(format)
  // The same narrowing as the website: hidden lines out, and in validated-only mode, unvalidated lines out by omission
  const cells = scopeCellsForExport(all, o.validatedOnly ? 'validated-only' : 'current')
  const fileName = `${o.baseName}.${info.ext}`
  if (info.timed && !hasTimings(cells)) throw new Error('This file’s lines have no timings, so there are no subtitles to write. Subtitle files come from imported subtitles or a film.')
  if (format === 'docx') return { fileName, mimeType: info.mime, bytes: await o.zip(docxFromLinesFiles(cells, {})) }
  let text: string
  try {
    text = captureText(() => {
      switch (format) {
        case 'srt':
          return exportSrt(cells)
        case 'vtt':
          return exportVtt(cells, undefined, {})
        case 'md':
          return exportMarkdownStructured(cells)
        case 'csv':
          return exportCsv(cells)
        case 'xlf':
          return exportXliff12Structured(cells, o.file.sourceLanguage || 'en', o.file.targetLanguage || 'en')
        case 'tmx':
          return exportTmxStructured(cells, o.file.sourceLanguage || 'en', o.file.targetLanguage || 'en')
        case 'dump':
          return exportPlainTextDump(cells, { title: o.fileTitle, includeRefs: true })
      }
    })
  } catch (e) {
    // XLIFF and TMX re-use an XLIFF/TMX file's own segment markup, which needs the browser's XML parser
    if (e instanceof ReferenceError) throw new Error('This file came from XLIFF or TMX with markup the phone can’t rewrite. Export it on a computer.')
    throw e
  }
  return { fileName, mimeType: info.mime, text }
}

/**
 * Runs a website exporter and returns the words it put in its Blob. The exporters build a Blob from strings; a phone's
 * Blob can't be read back synchronously, so a stand-in that keeps the parts is used while the exporter runs.
 */
export function captureText(make: () => Blob): string {
  const real = globalThis.Blob
  class Kept {
    readonly parts: unknown[]
    readonly type: string
    constructor(parts: unknown[] = [], opts?: { type?: string }) {
      this.parts = parts
      this.type = opts?.type ?? ''
    }
  }
  ;(globalThis as { Blob: unknown }).Blob = Kept
  try {
    const made = make() as unknown as Kept
    return made.parts.map((p) => (typeof p === 'string' ? p : String(p))).join('')
  } finally {
    ;(globalThis as { Blob: unknown }).Blob = real
  }
}

/** The made file's name: the file's title and language, safe for any phone's file system. */
export function exportBaseName(title: string, language: string): string {
  return `${title} ${language}`.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-') || 'Export'
}

/** The USFM book's chapter number for the server's chapter export; undefined = the whole book. */
export type SourceExportOptions = { validatedOnly: boolean; chapter?: number }
