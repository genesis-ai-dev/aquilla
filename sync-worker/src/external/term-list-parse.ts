// Read a term list an agent uploaded (AQU-2968) into glossary concepts.
//
// CSV/TSV goes to the reader the in-app glossary import uses, so a sheet means
// the same thing on both doors. A Markdown or Word list is first turned into
// rows (its table, or its "source - target" lines) and then read by that same
// reader. Ids on the returned concepts are throwaway: the caller matches on the
// source term.

import { importConceptsCsv, isTermListHeader } from '../../../src/lib/terminology/csv'
import type { Concept } from '../../../src/lib/terminology/types'
import {
  elementsByTagName,
  isElement,
  parseXmlLite,
  type XmlElement,
} from '../../../src/lib/parsers/xml-lite'
import { readZipLite, readZipLiteEntryText } from '../../../src/lib/parsers/zip-lite'
import { assertSafeArchiveInputSize, assertSafeZipLiteArchive } from '../../../src/lib/parsers/zip-safety'
import { MAX_DOCX_BYTES } from '../../../shared/docx-limit'

export const TERM_LIST_EXTENSIONS = ['.csv', '.tsv', '.txt', '.md', '.docx'] as const
/** A term list is text; 5 MB is far past any real one. */
export const TERM_LIST_MAX_BYTES = 5 * 1024 * 1024
/** Inflated word/document.xml a Worker can hold as a tree. */
const MAX_DOCX_XML_CHARS = 16 * 1024 * 1024

const POSITIONAL_HEADER = ['source', 'target', 'note']

export interface ParsedTermList {
  concepts: Concept[]
  /** Lines of a Word or Markdown list that were not a "source - target" pair. */
  skippedLines: number
}

/** A refusal worded for the person whose file it is. */
export class TermListError extends Error {}

export function termListExtension(name: string): (typeof TERM_LIST_EXTENSIONS)[number] | null {
  const lower = name.toLowerCase()
  return TERM_LIST_EXTENSIONS.find((ext) => lower.endsWith(ext)) ?? null
}

export async function parseTermList(name: string, bytes: Uint8Array): Promise<ParsedTermList> {
  const ext = termListExtension(name)
  if (!ext) {
    throw new TermListError(`"${name}" is not a term list this tool reads (${TERM_LIST_EXTENSIONS.join(', ')})`)
  }
  const max = ext === '.docx' ? MAX_DOCX_BYTES : TERM_LIST_MAX_BYTES
  if (bytes.byteLength > max) {
    throw new TermListError(`"${name}" is over the ${max / (1024 * 1024)} MB limit for a term list`)
  }
  if (ext === '.docx') return fromBlocks(await docxBlocks(bytes))
  const text = decodeText(name, bytes)
  if (ext === '.md') return fromBlocks(markdownBlocks(text))
  return { concepts: importConceptsCsv(text), skippedLines: 0 }
}

/** Excel saves "Unicode Text" as UTF-16. Any other encoding is refused: read as
 *  UTF-8 it would put broken letters in the glossary without a word. */
function decodeText(name: string, bytes: Uint8Array): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  try {
    return new TextDecoder(encoding, { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    throw new TermListError(`"${name}" is not UTF-8 text. Save it as UTF-8 (in Excel: "CSV UTF-8") and upload it again`)
  }
}

// ── Word and Markdown ────────────────────────────────────────────────────────

interface Blocks {
  tables: { rows: string[][]; firstRowIsHeader: boolean }[]
  lines: string[]
}

/** A document with a table of two or more columns keeps its terms there, and
 *  the text around it is prose. Without one, each line is a candidate. */
function fromBlocks({ tables, lines }: Blocks): ParsedTermList {
  const wide = tables.filter((t) => t.rows.some((row) => row.length >= 2))
  if (wide.length > 0) {
    return { concepts: mergeConcepts(wide.flatMap((t) => conceptsFromTable(t.rows, t.firstRowIsHeader))), skippedLines: 0 }
  }
  const pairs = lines.map(splitPair)
  const rows = pairs.filter((pair): pair is string[] => pair !== null)
  return {
    concepts: rows.length > 0 ? readRows([POSITIONAL_HEADER, ...rows]) : [],
    skippedLines: pairs.length - rows.length,
  }
}

function conceptsFromTable(rows: string[][], firstRowIsHeader: boolean): Concept[] {
  if (rows.length === 0) return []
  if (isTermListHeader(rows[0])) return readRows(rows)
  // Columns headed in words we do not know are read by position.
  return readRows([POSITIONAL_HEADER, ...(firstRowIsHeader ? rows.slice(1) : rows)])
}

/** Two tables may repeat a source term; one concept carries both renderings. */
export function mergeConcepts(concepts: Concept[]): Concept[] {
  const byKey = new Map<string, Concept>()
  for (const c of concepts) {
    const key = c.sourceTerm.trim().toLowerCase()
    const seen = byKey.get(key)
    if (!seen) byKey.set(key, { ...c, renderings: [...c.renderings] })
    else {
      seen.renderings.push(...c.renderings)
      if (!seen.notes && c.notes) seen.notes = c.notes
    }
  }
  return [...byKey.values()]
}

/** Every cell quoted, so nothing inside one can be read as a separator. */
function readRows(rows: string[][]): Concept[] {
  return importConceptsCsv(rows.map((row) => row.map((c) => `"${c.replace(/"/g, '""')}"`).join('\t')).join('\n'))
}

const BULLET_RE = /^\s*(?:[-*+•‣◦–]|\d+[.)])\s+/
/** Longest-lived separators first; a spaced hyphen before a colon, so
 *  "Son of Man - Menschensohn: see note" splits where the writer meant.
 *  `(?<!\s)` starts a match only where a run of spaces does; without it a long
 *  run is rescanned from every space in it. */
const SEPARATORS = [/\t+/, /(?<!\s)\s+(?:→|->|=>|=)\s+/, /(?<!\s)\s+[—–-]\s+/, /:\s+/]

/** "grace - Gnade - not Anmut" → [grace, Gnade, "not Anmut"]; null for prose. */
function splitPair(line: string): string[] | null {
  for (const separator of SEPARATORS) {
    const [source, target, ...note] = line.split(separator).map((part) => part.trim())
    if (source && target) return [source, target, note.filter(Boolean).join(' - ')]
  }
  return null
}

function markdownBlocks(text: string): Blocks {
  const tables: Blocks['tables'] = []
  const bullets: string[] = []
  const plain: string[] = []
  let table: string[][] | null = null
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim()
    if (line.startsWith('|')) {
      const cells = markdownRow(line)
      if (!table) tables.push({ rows: (table = []), firstRowIsHeader: true })
      if (!cells.every((c) => /^:?-+:?$/.test(c))) table.push(cells)
      continue
    }
    table = null
    if (!line || line.startsWith('#') || /^([-*_])(\s*\1){2,}$/.test(line)) continue
    if (BULLET_RE.test(line)) bullets.push(stripEmphasis(line.replace(BULLET_RE, '')))
    else plain.push(stripEmphasis(line))
  }
  // A bulleted list is the list; the sentences around it are not terms.
  return { tables, lines: bullets.length > 0 ? bullets : plain }
}

function markdownRow(line: string): string[] {
  return line
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => stripEmphasis(cell.replace(/\\\|/g, '|').trim()))
}

/** Past this a line is prose. The patterns below take time proportional to the
 *  square of its length. */
const MAX_EMPHASIS_CHARS = 1_000

function stripEmphasis(text: string): string {
  if (text.length > MAX_EMPHASIS_CHARS) return text
  return text.replace(/(\*\*|__|`)(.+?)\1/g, '$2').replace(/(^|\s)[*_](\S(?:.*?\S)?)[*_](?=\s|$|[:,;.])/g, '$1$2')
}

const TOO_COMPLEX = 'the Word file is too complex to read; save the list as CSV and upload that'

async function docxBlocks(bytes: Uint8Array): Promise<Blocks> {
  let xml: string | null
  try {
    assertSafeArchiveInputSize(bytes.byteLength, 'DOCX file')
    const archive = readZipLite(bytes)
    assertSafeZipLiteArchive(archive, 'DOCX file')
    // Refused before it is inflated: a character is at most three UTF-8 bytes
    // per UTF-16 unit, so nothing the check below accepts is turned away here.
    if ((archive.byName.get('word/document.xml')?.uncompressedSize ?? 0) > MAX_DOCX_XML_CHARS * 3) {
      throw new TermListError(TOO_COMPLEX)
    }
    xml = await readZipLiteEntryText(archive, 'word/document.xml')
  } catch (error) {
    if (error instanceof TermListError) throw error
    throw new TermListError('the Word file could not be opened; save it again as .docx and upload it')
  }
  if (xml === null) throw new TermListError('the file is not a Word document')
  if (xml.length > MAX_DOCX_XML_CHARS) {
    throw new TermListError(TOO_COMPLEX)
  }
  const blocks: Blocks = { tables: [], lines: [] }
  collectDocx(parseXmlLite(xml), blocks)
  return blocks
}

function collectDocx(element: XmlElement, out: Blocks): void {
  for (const child of element.children) {
    if (!isElement(child)) continue
    if (child.tagName === 'w:tbl') {
      const rows = elementsByTagName(child, 'w:tr').map((row) =>
        elementsByTagName(row, 'w:tc').map((cell) =>
          elementsByTagName(cell, 'w:p').map(docxText).join('\n').trim(),
        ),
      )
      out.tables.push({ rows: rows.filter((row) => row.some(Boolean)), firstRowIsHeader: false })
    } else if (child.tagName === 'w:p') {
      const line = docxText(child).replace(BULLET_RE, '').trim()
      if (line) out.lines.push(line)
    } else {
      collectDocx(child, out)
    }
  }
}

/** A paragraph's visible text. Deleted text (w:delText) and the old-reader copy
 *  of a drawing (mc:Fallback) are not part of it. */
function docxText(element: XmlElement): string {
  let out = ''
  for (const child of element.children) {
    if (!isElement(child)) continue
    if (child.tagName === 'w:t') out += child.children.map((n) => (isElement(n) ? '' : n.text)).join('')
    else if (child.tagName === 'w:tab') out += '\t'
    else if (child.tagName === 'w:br') out += '\n'
    else if (child.tagName !== 'mc:Fallback' && child.tagName !== 'w:pPr') out += docxText(child)
  }
  return out
}
