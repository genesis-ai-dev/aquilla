/**
 * CSV/TSV bilingual importer.
 *
 * Column heuristic:
 *   - 2 columns:  col[0]=source, col[1]=target
 *   - 3+ columns: if col[0] looks like an id (no spaces, short, ascii-ish),
 *                 col[0]=id, col[1]=source, col[2]=target.
 *                 Otherwise col[0]=source, col[1]=target (id column ignored).
 *   - 4th column: treated as context/note and appended to the `context` field
 *                 when the header names it "context", "note", "notes",
 *                 "comment", or "comments"; or when there is no header and a
 *                 4th column is present (positional fallback).
 *   - 5th+ columns: currently ignored (preserved for future use).
 *
 * Header row detection: if the first row has no cell that starts with a digit
 * and none of the cells match a bilingual-field name heuristic, and all cells
 * are short ASCII strings, we treat it as a header and skip it.
 *
 * RFC-4180 quoting: double-quoted fields, embedded quotes escaped as "",
 * embedded newlines inside quotes are preserved.
 *
 * BOM handling: leading UTF-8 BOM (U+FEFF) is stripped from the input string.
 * When Excel exports UTF-16 CSVs, the caller's TextDecoder preserves the BOM
 * character in the resulting string — we strip it here so the first cell is
 * not corrupted.
 */

import { v4 as uuid } from "uuid"
import type { TranslatableString } from "./core-types"
import { restoreOurExportRows } from "../export/exporters/csv-safety"

// ─── RFC-4180 parser ─────────────────────────────────────────────────────────

/**
 * Parse a single CSV/TSV string into rows of fields.
 * Handles:
 *   - Comma and tab delimiters (auto-detected)
 *   - Double-quoted fields with embedded commas, tabs, newlines
 *   - Doubled-quote escaping inside quoted fields ("")
 */
export function parseCsvRows(text: string, saysTab = false): string[][] {
  // Strip leading BOM (U+FEFF) — present in UTF-8 BOM and UTF-16 files after
  // TextDecoder decodes them. Without this strip, the first field of the first
  // row starts with an invisible BOM character that breaks header detection and
  // column name matching.
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1)
  }

  return splitRows(text, detectDelimiter(text, saysTab))
}

/**
 * The delimiter {@link parseCsvRows} splits `text` on for the same `saysTab`.
 * AQU-1311: a caller that records what kind of file this is (CSV or TSV) asks
 * here, so the kind it stores is the decision that split the lines.
 */
export function csvDelimiter(text: string, saysTab = false): "," | "\t" {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return detectDelimiter(text, saysTab)
}

/**
 * AQU-1311 (review): a file that says it is tab-separated (a .tsv, or a file
 * the caller has read as TSV) is split on tabs, unless no line has a tab
 * between two fields. A TSV of prose has more commas than tabs, so the count
 * below read it as a CSV and lost every line. Anything else is decided as it
 * always was: more tabs than commas in the first 1024 characters means tab
 * (tabs inside quoted fields do not count).
 */
function detectDelimiter(text: string, saysTab: boolean): "," | "\t" {
  if (saysTab && splitRows(text.slice(0, 8192), "\t").some((row) => row.length >= 2)) return "\t"
  // Tabs are counted outside quoted fields only (AQU-1311): a quoted tab is
  // text, never a separator, and our CSV export quotes every field holding a
  // tab. Commas are counted as dev counts them.
  const head = text.slice(0, 1024)
  const tabs = (head.replace(/"(?:[^"]|"")*"/g, "").match(/\t/g) || []).length
  return tabs > (head.match(/,/g) || []).length ? "\t" : ","
}

/** A file whose name says it is tab-separated. */
export function namedTabSeparated(fileName: string): boolean {
  return fileName.toLowerCase().endsWith(".tsv")
}

/** RFC-4180-style split of `text` into rows of fields on `delimiter`. */
function splitRows(text: string, delimiter: "," | "\t"): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let inQuote = false
  let i = 0

  while (i < text.length) {
    const ch = text[i]

    if (inQuote) {
      if (ch === '"') {
        // Peek ahead: doubled quote = literal quote char
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        // Closing quote
        inQuote = false
        i++
        continue
      }
      field += ch
      i++
      continue
    }

    // Not in quote
    if (ch === '"') {
      inQuote = true
      i++
      continue
    }

    if (ch === delimiter) {
      row.push(field)
      field = ""
      i++
      continue
    }

    if (ch === "\r") {
      // CR or CRLF — treat as row separator
      row.push(field)
      field = ""
      rows.push(row)
      row = []
      if (text[i + 1] === "\n") i++
      i++
      continue
    }

    if (ch === "\n") {
      row.push(field)
      field = ""
      rows.push(row)
      row = []
      i++
      continue
    }

    field += ch
    i++
  }

  // Flush final field/row
  if (field || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  // AQU-1311: drop the apostrophe our export puts before =, +, -, @, tab or
  // CR, so every CSV/TSV reader built on this parser gets the exported text.
  // q124: only in a file of ours, known by its header row; any other file
  // keeps every apostrophe it has.
  return restoreOurExportRows(rows)
}

// ─── header detection ────────────────────────────────────────────────────────

const KNOWN_SOURCE_HEADERS = new Set([
  "source", "src", "original", "sourcetext", "source_text",
  "en", "english", "from",
])
const KNOWN_TARGET_HEADERS = new Set([
  "target", "tgt", "translation", "translated", "targettext", "target_text",
  "to",
])
const KNOWN_ID_HEADERS = new Set([
  "id", "key", "identifier", "ref", "unit", "tuid", "segment id", "segid",
])
const KNOWN_CONTEXT_HEADERS = new Set([
  "context", "note", "notes", "comment", "comments", "description", "translator note",
])

/**
 * Return true if the first row looks like a header row.
 * We only consider a row a header when at least one cell is a recognised
 * bilingual field keyword. A pure positional fallback would misclassify
 * real data rows (e.g. "Hello,Hola") as headers.
 */
export function isHeaderRow(row: string[]): boolean {
  if (row.length < 2) return false
  const lc = row.map((c) => c.trim().toLowerCase())
  return lc.some(
    (c) => KNOWN_SOURCE_HEADERS.has(c) || KNOWN_TARGET_HEADERS.has(c) || KNOWN_ID_HEADERS.has(c),
  )
}

// ─── column layout detection ─────────────────────────────────────────────────

interface ColLayout {
  idCol: number | null
  srcCol: number
  tgtCol: number
  /** Column index for context/note (4th column). null = not available. */
  ctxCol: number | null
}

/**
 * Determine column layout from the first content row (after any header).
 * Returns null if we can't determine a valid layout (< 2 columns).
 */
function detectLayout(headerRow: string[] | null, contentRow: string[]): ColLayout | null {
  if (contentRow.length < 2) return null

  if (headerRow) {
    // Use header names to assign columns
    const lc = headerRow.map((c) => c.trim().toLowerCase())
    let idCol: number | null = null
    let srcCol = -1
    let tgtCol = -1
    let ctxCol: number | null = null
    for (let i = 0; i < lc.length; i++) {
      if (KNOWN_ID_HEADERS.has(lc[i]) && idCol === null) idCol = i
      else if (KNOWN_SOURCE_HEADERS.has(lc[i]) && srcCol === -1) srcCol = i
      else if (KNOWN_TARGET_HEADERS.has(lc[i]) && tgtCol === -1) tgtCol = i
      else if (KNOWN_CONTEXT_HEADERS.has(lc[i]) && ctxCol === null) ctxCol = i
    }
    // If we found both source and target, use them
    if (srcCol !== -1 && tgtCol !== -1) return { idCol, srcCol, tgtCol, ctxCol }
    // If only one or neither recognized, fall through to positional
  }

  // Positional heuristic
  if (contentRow.length === 2) {
    return { idCol: null, srcCol: 0, tgtCol: 1, ctxCol: null }
  }

  // 3+ columns: check if col[0] looks like an id (no spaces, short)
  const firstCell = contentRow[0].trim()
  const looksLikeId =
    firstCell.length <= 64 &&
    !/\s/.test(firstCell) &&
    !/[^\x20-\x7e]/.test(firstCell)

  if (looksLikeId) {
    // col[0]=id, col[1]=source, col[2]=target, col[3]=context (if present)
    const ctxCol = contentRow.length >= 4 ? 3 : null
    return { idCol: 0, srcCol: 1, tgtCol: 2, ctxCol }
  }
  // col[0]=source, col[1]=target, col[2]=context (if present)
  const ctxCol = contentRow.length >= 3 ? 2 : null
  return { idCol: null, srcCol: 0, tgtCol: 1, ctxCol }
}

// ─── entry point ─────────────────────────────────────────────────────────────

/**
 * Parse a CSV or TSV bilingual file.
 * Auto-detects delimiter, optional header row, and optional leading id column.
 */
export function parseCsvBilingual(text: string, saysTab = false): TranslatableString[] {
  const rows = parseCsvRows(text, saysTab)
  if (rows.length === 0) return []

  // Filter out completely-empty rows
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim().length > 0))
  if (nonEmpty.length === 0) return []

  // Header detection
  let headerRow: string[] | null = null
  let dataRows = nonEmpty
  if (isHeaderRow(nonEmpty[0])) {
    headerRow = nonEmpty[0]
    dataRows = nonEmpty.slice(1)
  }

  if (dataRows.length === 0) return []

  const layout = detectLayout(headerRow, dataRows[0])
  if (!layout) return []

  const results: TranslatableString[] = []
  let rowIndex = 0

  for (const row of dataRows) {
    rowIndex++
    const original = (row[layout.srcCol] ?? "").trim()
    const translated = (row[layout.tgtCol] ?? "").trim()
    const idValue = layout.idCol !== null ? (row[layout.idCol] ?? "").trim() : ""
    const ctxNote = layout.ctxCol !== null ? (row[layout.ctxCol] ?? "").trim() : ""

    if (!original) continue

    // Build context: id (or row number) optionally annotated with the context/note column
    const baseContext = idValue || `Row ${rowIndex}`
    const context = ctxNote ? `${baseContext} — ${ctxNote}` : baseContext

    results.push({
      id: uuid(),
      original,
      translated,
      context,
      group: idValue || `row-${rowIndex}`,
      type: "text",
    })
  }

  return results
}
