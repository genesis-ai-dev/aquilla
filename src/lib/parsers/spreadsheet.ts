/**
 * AQU-316: Spreadsheet parser for CSV and XLSX files.
 *
 * CSV: re-exports parseCsvRows from csv-bilingual (no dependency).
 * XLSX: XLSX is a ZIP archive; JSZip reads its central directory and handles
 * the ZIP variants emitted by Excel, LibreOffice, and Google Sheets. We then
 * extract the shared strings table + each sheet's XML and return rows as
 * string[][].
 *
 * Encrypted XLSXs are not supported (they require an Office encryption
 * container rather than a normal Open Packaging Convention ZIP).
 *
 * Column mapping is done by the caller (ColumnMappingPanel) using the
 * SpreadsheetSheet interface returned here.
 */

import JSZip from "jszip"
import { namedTabSeparated, parseCsvRows } from "./csv-bilingual"
import { restoreOurExportRows } from "../export/exporters/csv-safety"
import type { CameraState } from "@/lib/sync/cells-read-types"
import { assertSafeArchiveInputSize, assertSafeZipArchive } from "./zip-safety"
export { parseCsvRows }

// ─── XLSX sheet XML parser ────────────────────────────────────────────────────

/** Japanese cells carry their pronunciation beside the text; it is not the text. */
function withoutReadings(xml: string): string {
  return xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")
}

/**
 * Extract all <si> (shared string) values from the xl/sharedStrings.xml text.
 * Returns an array indexed by shared-string id.
 */
function parseSharedStrings(xml: string): string[] {
  const strs: string[] = []
  // Each <si>…</si> block = one string. Collect all <t> text values within it.
  // An empty one, `<si/>`, still has a number: skipping it shifted every string
  // after it by one.
  const siRegex = /<si\s*\/>|<si>([\s\S]*?)<\/si>/g
  let siMatch: RegExpExecArray | null
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const block = withoutReadings(siMatch[1] ?? "")
    const tRegex = /<t(?:\s[^>]*)?>([^<]*)<\/t>/g
    let tMatch: RegExpExecArray | null
    let value = ""
    while ((tMatch = tRegex.exec(block)) !== null) {
      value += tMatch[1]
    }
    // Decode common XML entities
    strs.push(decodeXmlEntities(value))
  }
  return strs
}

/**
 * Decode the entities an xlsx may carry, in the ONE order that round-trips.
 *
 * `&amp;` MUST GO LAST, and this is not a style preference — it decoded first
 * until 2026-08-20, which silently rewrote any cell whose real text contained
 * an entity. A character note reading `&lt;` (the four literal characters) is
 * written by any conforming writer as `&amp;lt;`; decoding `&amp;` first turns
 * that into `&lt;`, and the next replace turns it into `<`. The text that came
 * back was not the text that went in, and nothing announced it.
 *
 * Numeric character references are handled for the same round-trip reason: our
 * writer emits `&#13;` for a carriage return, because a LITERAL CR in element
 * content is normalised to LF by every conforming XML parser (XML 1.0 §2.11) —
 * so a cell containing one would come back with a different line ending. They
 * are decoded before `&amp;` too, so a literal `&#13;` in somebody's text
 * (written out as `&amp;#13;`) survives as text rather than becoming a control
 * character.
 */
function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&")
}

/**
 * Parse a single xl/worksheets/sheetN.xml into rows of strings.
 * Each <row> contains <c> cells; shared strings have t="s", inline strings
 * t="inlineStr", numbers have no t attr (or t="n").
 */
function parseSheetXml(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = []
  const rowRegex = /<row[^>]*>([\s\S]*?)<\/row>/g
  let rowMatch: RegExpExecArray | null
  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowXml = rowMatch[1]
    const cells: { col: number; value: string }[] = []
    // A formatted cell with nothing in it is written `<c r="C2" s="3"/>`. Read
    // as an opening tag it ran on to the next cell's end, so that cell's value
    // landed in this column and its own column came back empty.
    const cellRegex = /<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cellMatch: RegExpExecArray | null
    while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
      const attrs = cellMatch[1]
      const inner = cellMatch[2]
      if (inner === undefined) continue

      // Get cell ref (e.g. "A1", "B3") to determine column index
      const rMatch = /r="([A-Z]+)(\d+)"/.exec(attrs)
      const colStr = rMatch?.[1] ?? ""
      const col = colLetterToIndex(colStr)

      // Determine type
      const tMatch = /t="([^"]*)"/.exec(attrs)
      const cellType = tMatch?.[1] ?? ""

      let value = ""
      if (cellType === "s") {
        // Shared string
        const vMatch = /<v>(\d+)<\/v>/.exec(inner)
        if (vMatch) {
          const idx = parseInt(vMatch[1], 10)
          value = sharedStrings[idx] ?? ""
        }
      } else if (cellType === "inlineStr") {
        // `<t>` may carry attributes — xml:space="preserve" is normal when a
        // value has leading or trailing spaces.
        // Text with mixed formatting is written in several pieces.
        value = decodeXmlEntities([...withoutReadings(inner).matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(""))
      } else {
        // Number, boolean, or formula result — AND `t="str"`, which is a
        // STRING despite living on this branch. Everything here must therefore
        // be decoded like any other text.
        //
        // It was not, until 2026-08-18, and the client's audio character sheet
        // is the file that found it: written with no shared-strings table and
        // every cell as `t="str"`, so `MARY MAGDALENE&apos;S FATHER` arrived
        // with the entity intact and would have been filed as a second,
        // separate character from the `MARY MAGDALENE'S FATHER` already in the
        // roster. Silently doubling a cast is a bad way to learn that the
        // decode was attached to the two branches that happened to be tested.
        const vMatch = /<v>([^<]*)<\/v>/.exec(inner)
        value = decodeXmlEntities(vMatch?.[1] ?? "")
        // For formulas, also check <is><t> inline string override
        const isMatch = /<is><t(?:\s[^>]*)?>([^<]*)<\/t><\/is>/.exec(inner)
        if (isMatch) value = decodeXmlEntities(isMatch[1])
      }

      cells.push({ col, value })
    }

    if (cells.length === 0) continue

    // Build a dense row (fill gaps with empty strings)
    const maxCol = Math.max(...cells.map((c) => c.col))
    const row: string[] = new Array(maxCol + 1).fill("")
    for (const c of cells) row[c.col] = c.value
    rows.push(row)
  }
  return rows
}

/** Convert A→0, B→1, Z→25, AA→26, etc. */
function colLetterToIndex(col: string): number {
  let n = 0
  for (const ch of col) {
    n = n * 26 + (ch.charCodeAt(0) - 64)
  }
  return n - 1
}

// ─── Public API ───────────────────────────────────────────────────────────────

export interface SpreadsheetSheet {
  /** Sheet name (e.g. "Sheet1", or the Excel sheet tab name). */
  name: string
  /** All rows including any header row. rows[0] is the first row. */
  rows: string[][]
}

/**
 * Parse a CSV string into a single sheet.
 */
export function parseCsvToSheet(text: string, fileName: string): SpreadsheetSheet {
  const rows = parseCsvRows(text, namedTabSeparated(fileName))
  return { name: fileName, rows }
}

/**
 * AQU-1311 (review): a CSV of ours opened in Excel and saved as .xlsx keeps
 * the export's guard apostrophe as cell text (Excel needs none in a cell it
 * stores as text), so it is dropped here as on a CSV read: only from a sheet
 * whose first row is one of our headers (q124).
 */
function restoreSheet(rows: string[][]): string[][] {
  return restoreOurExportRows(rows)
}

/**
 * Parse an XLSX ArrayBuffer into one sheet per worksheet tab.
 * Returns the sheets in workbook order. Each sheet's `rows` includes headers.
 *
 * The XML reader handles the common case (string/number cells, shared strings
 * table, and cached formula values).
 * Complex features (formulas that depend on external data, pivot tables,
 * encrypted workbooks) are not supported.
 */
export async function parseXlsxToSheets(buffer: ArrayBuffer): Promise<SpreadsheetSheet[]> {
  assertSafeArchiveInputSize(buffer.byteLength, "XLSX workbook")
  let archive: JSZip
  try {
    archive = await JSZip.loadAsync(buffer)
  } catch (error) {
    throw new Error(`Could not read XLSX archive: ${error instanceof Error ? error.message : String(error)}`)
  }
  assertSafeZipArchive(archive, "XLSX workbook")

  const readEntry = async (path: string): Promise<string | null> => {
    const entry = archive.file(path)
    return entry ? entry.async("string") : null
  }

  // Shared strings table (optional — some XLSXs inline all strings)
  let sharedStrings: string[] = []
  const ssXml = await readEntry("xl/sharedStrings.xml")
  if (ssXml) sharedStrings = parseSharedStrings(ssXml)

  // Workbook: get sheet names + rIds in order
  const wbXml = await readEntry("xl/workbook.xml")
  const sheetMeta: { name: string; rId: string }[] = []
  if (wbXml) {
    const sheetRegex = /<sheet\s[^>]*name="([^"]*)"[^>]*r:id="([^"]*)"[^>]*\/?>/g
    let m: RegExpExecArray | null
    while ((m = sheetRegex.exec(wbXml)) !== null) {
      sheetMeta.push({ name: decodeXmlEntities(m[1]), rId: m[2] })
    }
  }

  // Workbook relationships: rId → sheet path
  const relsXml = await readEntry("xl/_rels/workbook.xml.rels")
  const rIdToPath = new Map<string, string>()
  if (relsXml) {
    const relRegex = /<Relationship\s[^>]*Id="([^"]*)"[^>]*Target="([^"]*)"[^>]*\/?>/g
    let m: RegExpExecArray | null
    while ((m = relRegex.exec(relsXml)) !== null) {
      // Target is relative to xl/; may or may not have "worksheets/" prefix
      const target = m[2].startsWith("/") ? m[2].slice(1) : `xl/${m[2]}`
      rIdToPath.set(m[1], target)
    }
  }

  // Parse each sheet
  const sheets: SpreadsheetSheet[] = []
  for (const meta of sheetMeta) {
    const path = rIdToPath.get(meta.rId)
    if (!path) continue
    const sheetXml = await readEntry(path)
    if (!sheetXml) continue
    const rows = restoreSheet(parseSheetXml(sheetXml, sharedStrings))
    sheets.push({ name: meta.name, rows })
  }

  // Fallback: if no workbook relationships, enumerate sheet files directly
  if (sheets.length === 0) {
    let i = 1
    while (true) {
      const sheetXml = await readEntry(`xl/worksheets/sheet${i}.xml`)
      if (!sheetXml) break
      const rows = restoreSheet(parseSheetXml(sheetXml, sharedStrings))
      sheets.push({ name: `Sheet${i}`, rows })
      i++
    }
  }

  if (sheets.length === 0) {
    throw new Error("The XLSX workbook does not contain any readable worksheets.")
  }
  return sheets
}

// ─── Column mapping types ────────────────────────────────────────────────────

/**
 * AQU-316: User-configured column mapping for a spreadsheet sheet.
 * `null` = "not mapped / ignore".
 */
export interface ColumnMapping {
  sourceCol: number | null
  targetCol: number | null
  /** Cell label / ref column (e.g. "GEN 1:1"). */
  labelCol: number | null
  /** Optional semantic unit type (verse, heading, cue, paragraph, etc.). */
  typeCol?: number | null
  /** Cast / character name column. */
  castCol: number | null
  /** Start timestamp column (numeric seconds or HH:MM:SS). */
  startCol: number | null
  /** End timestamp column. */
  endCol: number | null
}

/**
 * Apply a ColumnMapping to a sheet's rows (skipping any title and header rows)
 * and produce TranslatableString-compatible objects.
 */
import type { TranslatableString } from "./types"
import { v4 as uuid } from "uuid"
import { resolveTargetCommitParent } from "@/lib/sync/target-commit-parent"

export interface MappedRow {
  id: string
  original: string
  translated: string
  /** Canonical ref / cell label (e.g. "GEN 1:1") */
  ref: string
  type?: string
  /** One-based row in the source sheet (counting any title and header rows). */
  sourceRow?: number
  castName: string | undefined
  start: number | undefined
  end: number | undefined
}

/**
 * Convert a timestamp string (HH:MM:SS, HH:MM:SS.mmm, or bare number of seconds)
 * to seconds. Returns undefined when unparseable. Exported for the target
 * import's Start/End columns (AQU-1375), so both read timestamps alike.
 */
export function parseTimestamp(s: string): number | undefined {
  const trimmed = s.trim()
  if (!trimmed) return undefined
  // Bare number
  const n = Number(trimmed)
  if (!isNaN(n)) return n
  // HH:MM:SS or HH:MM:SS.mmm
  const parts = trimmed.split(":")
  if (parts.length === 3) {
    const [h, m, sec] = parts.map(Number)
    if (!isNaN(h) && !isNaN(m) && !isNaN(sec)) return h * 3600 + m * 60 + sec
  }
  if (parts.length === 2) {
    const [m, sec] = parts.map(Number)
    if (!isNaN(m) && !isNaN(sec)) return m * 60 + sec
  }
  return undefined
}

/** Column names the mapping screen recognises, lower-cased, per field. */
export const COLUMN_NAMES = {
  source: ["source", "src", "original", "source_text", "sourcetext", "en", "english"],
  target: ["target", "tgt", "translation", "translated", "target_text", "targettext"],
  label: ["ref", "reference", "id", "label", "cell", "verse", "canonical_ref", "key"],
  type: ["type", "kind", "cell_type", "unit_type", "record_type"],
  cast: ["cast", "character", "speaker", "cast_name", "character_name"],
  start: ["start", "start_time", "timein", "time_in", "startms"],
  end: ["end", "end_time", "timeout", "time_out", "endms"],
}

/** How far down a sheet its table may start: a title, a date, a blank line. */
export const TABLE_START_ROWS = 10

/**
 * Guess the row a sheet's table starts at (0 = the first), for a sheet with a
 * title above its column names. Rows above the guess are not imported, so it
 * moves off the first row only on good evidence; the mapping screen lets a
 * person change it. In order:
 *  - the first row, when it names one of several columns;
 *  - the first row holding two names we know, under emptier rows;
 *  - the first row, when it is a column name by itself;
 *  - the first row with several cells filled, when most rows after it have too.
 */
export function guessTableStart(rows: string[][]): number {
  const known = new Set(Object.values(COLUMN_NAMES).flat())
  const filled = (row: string[]) => row.filter((cell) => cell.trim() !== "").length
  const namesIn = (row: string[]) => row.filter((cell) => known.has(cell.trim().toLowerCase())).length
  const mostRowsAfter = (index: number, hasColumns: (row: string[]) => boolean) => {
    const after = rows.slice(index + 1).filter((row) => filled(row) > 0)
    return after.filter(hasColumns).length * 2 > after.length
  }
  const top = rows.slice(0, TABLE_START_ROWS)
  if (top.length === 0) return 0
  const firstIsName = namesIn(top[0]) > 0
  if (firstIsName && filled(top[0]) > 1) return 0

  const named = top.findIndex((row) => namesIn(row) >= 2)
  if (
    named > 0 &&
    top.slice(0, named).every((row) => filled(row) < filled(top[named])) &&
    // By width, not filled cells: nobody may have translated a line yet.
    (!firstIsName || mostRowsAfter(named, (row) => row.length > 1))
  ) return named
  if (firstIsName) return 0

  const several = top.findIndex((row) => filled(row) > 1)
  return several > 0 && mostRowsAfter(several, (row) => filled(row) > 1) ? several : 0
}

/**
 * Apply mapping to rows. The first `dataStart` rows are not data (a title, the
 * column names) and are skipped.
 */
export function applyColumnMapping(
  rows: string[][],
  mapping: ColumnMapping,
  dataStart: number,
): MappedRow[] {
  const dataRows = rows.slice(dataStart)
  const results: MappedRow[] = []

  for (const [rowIndex, row] of dataRows.entries()) {
    const original = mapping.sourceCol !== null ? (row[mapping.sourceCol] ?? "").trim() : ""
    if (!original) continue

    const translated = mapping.targetCol !== null ? (row[mapping.targetCol] ?? "").trim() : ""
    const ref = mapping.labelCol !== null ? (row[mapping.labelCol] ?? "").trim() : ""
    const type = mapping.typeCol !== null && mapping.typeCol !== undefined
      ? (row[mapping.typeCol] ?? "").trim() || undefined
      : undefined
    const castName = mapping.castCol !== null ? (row[mapping.castCol] ?? "").trim() || undefined : undefined
    const start = mapping.startCol !== null ? parseTimestamp(row[mapping.startCol] ?? "") : undefined
    const end = mapping.endCol !== null ? parseTimestamp(row[mapping.endCol] ?? "") : undefined

    results.push({
      id: uuid(),
      original,
      translated,
      ref,
      type,
      sourceRow: rowIndex + dataStart + 1,
      castName,
      start,
      end,
    })
  }

  return results
}

/**
 * Convert MappedRow[] → TranslatableString[] (used to feed into the standard
 * bulkUploadSource pipeline).
 */
export function mappedRowsToStrings(rows: MappedRow[]): TranslatableString[] {
  const strings = rows.map((r, i) => {
    const explicitType = r.type?.trim().toLowerCase()
    const scriptureRef = /^([1-3]?[A-Z]{2,3})\s+(\d+):(\d+[a-z]?(?:-\d+[a-z]?)?)$/i.exec(r.ref)
    const canonicalRef = scriptureRef
      ? `${scriptureRef[1].toUpperCase()} ${Number(scriptureRef[2])}:${scriptureRef[3]}`
      : undefined
    const type: TranslatableString["type"] = /^(heading|header|title|section|chapter)$/.test(explicitType ?? "")
      ? "heading"
      : explicitType === "verse" || (!explicitType && canonicalRef)
        ? "verse"
        : explicitType === "list"
          ? "list"
          : /^(blockquote|quote)$/.test(explicitType ?? "")
            ? "blockquote"
            : explicitType === "paratext"
              ? "paratext"
              : explicitType === "cue" || (!explicitType && r.start !== undefined && r.end !== undefined)
                ? "cue"
                : "text"
    const scriptureScope = canonicalRef?.slice(0, canonicalRef.indexOf(":"))
    const structuralReference = scriptureScope && (type === "heading" || type === "paratext")
      ? `${scriptureScope}:${type === "heading" ? "h" : "p"}:${r.sourceRow ?? i + 1}`
      : undefined
    const identityReference = structuralReference ?? (type === "verse" ? canonicalRef : undefined)

    return {
      id: r.id,
      original: r.original,
      translated: r.translated,
      context: r.ref || `Row ${i + 1}`,
      group: identityReference ?? (r.ref || `row-${i + 1}`),
      ...(identityReference
        ? { globalReferences: [identityReference], ...(scriptureScope ? { section: scriptureScope } : {}) }
        : {}),
      ...(r.start !== undefined && r.end !== undefined ? { start: r.start, end: r.end } : {}),
      ...(r.castName ? { speaker: r.castName } : {}),
      type,
      ...(type === "text" ? { paragraphStart: true } : {}),
      metadata: {
        aquillaRecipe: {
          recipeId: "builtin:spreadsheet-mapping",
          record: r.sourceRow ?? i + 1,
          field: "source",
        },
        ...(r.ref && !canonicalRef ? { spreadsheetLabel: r.ref } : {}),
      },
    }
  })

  return strings.map((string, index) => {
    if ((string.type !== "heading" && string.type !== "paratext") || string.section) return string
    const nextScope = strings.slice(index + 1).find((candidate) => candidate.section)?.section
    const previousScope = strings.slice(0, index).reverse().find((candidate) => candidate.section)?.section
    const scriptureScope = nextScope ?? previousScope
    if (!scriptureScope || !/^[1-3]?[A-Z]{2,3}\s+\d+$/i.test(scriptureScope)) return string
    const occurrence = rows[index]?.sourceRow ?? index + 1
    const structuralReference = `${scriptureScope}:${string.type === "heading" ? "h" : "p"}:${occurrence}`
    return {
      ...string,
      section: scriptureScope,
      group: structuralReference,
      globalReferences: [structuralReference],
    }
  })
}

// ─── AQU-439: Cast-name / camera-angle splitter ──────────────────────────────

/**
 * Come and See encodes camera angle inside the character-label string:
 *   "Mary Magdalene   (on)"   →  voice = "Mary Magdalene", angle = "on"
 *   "Peter  (mixed)"          →  voice = "Peter",          angle = "mixed"
 *   "Anna   [on]"             →  voice = "Anna",           angle = "on"
 *   "Narrator"                →  voice = "Narrator",       angle = undefined
 *
 * The trailing bracket group is always separated from the name by one or more
 * spaces, and is either `(…)` or `[…]`. AQU-1279: a partner's cast sheet wrote
 * the angle in SQUARE brackets, which this only matched in round ones — so the
 * angle stayed glued to the name (`"Anna [on]"`), no `cameraState` was stored,
 * and the angle reached neither the editor nor the subtitle export. Both forms
 * are the same claim about the same line; the brackets a sheet happens to use
 * are not a reason to lose it. A group must open and close with the same kind,
 * so `"Anna (on]"` is still a name and not an angle.
 *
 * Synonym mapping (normalises common variants to CameraState literals):
 *   on    → "on"
 *   off   → "off"
 *   mixed → "mixed"
 *   group → "group"
 *   (any other text) → "mixed", as a last resort
 *
 * `group` USED TO FOLD INTO `mixed` here, on the reasoning that a group shot
 * is a mixed lip-sync constraint. It is its own state as of 2026-08-20: the
 * client's sheets distinguish the two, and folding them meant a corrected
 * workbook could never say `Group` again (AQU-646). See `CameraState`.
 *
 * The unknown-word fallback is deliberately NOT verbatim passthrough — an
 * older version of this comment claimed it was, while the code below has
 * always collapsed unrecognised angles to `mixed`. Storing an arbitrary word
 * as a camera state would put a value in the column that nothing downstream
 * can render or compare.
 */
export interface SplitCastName {
  /** The voice/character name with the angle suffix stripped. */
  voice: string
  /** Normalised CameraState, or undefined when no angle was present. */
  cameraState: CameraState | undefined
}

const CAMERA_STATE_SYNONYM_MAP: Record<string, CameraState> = {
  on: "on",
  off: "off",
  mixed: "mixed",
  group: "group",
}

/**
 * Split a raw cast_name string that may contain a trailing `(angle)` group.
 * Returns `{ voice, cameraState }` — the voice is always trimmed.
 */
export function splitCastName(raw: string): SplitCastName {
  const trimmed = raw.trim()
  // Match a trailing "(…)" or "[…]" preceded by whitespace. Each alternative
  // requires at least one character inside that is not a bracket of either
  // kind, so a group has to open and close with the same one.
  const match = /^(.*?)\s+(?:\(([^()[\]]+)\)|\[([^()[\]]+)\])\s*$/.exec(trimmed)
  if (!match) {
    return { voice: trimmed, cameraState: undefined }
  }
  const voice = match[1].trim()
  const angleRaw = (match[2] ?? match[3]).trim().toLowerCase()
  const cameraState = CAMERA_STATE_SYNONYM_MAP[angleRaw] ?? "mixed"
  return { voice, cameraState }
}

// ─── Paired source+target import (AQU-315) ───────────────────────────────────

/** Minimal source cell descriptor for matching (mirrors SourceCellRef from import.ts). */
export interface MatchableSourceCell {
  cellId: string
  fileId: string
  targetEventId?: string
  sourceEventId?: string
  translated: string
  canonicalRef?: string | null
}

/** One matched cell result (mirrors EBibleMatchedCell from import.ts). */
export interface MatchedCell {
  cellId: string
  fileId: string
  incomingText: string
  currentText: string
  hasConflict: boolean
  parentId: string
  ref: string
}

/** Match result (mirrors EBibleMatchResult from import.ts). */
export interface PairedMatchResult {
  matched: MatchedCell[]
  orphans: { ref: string; text: string }[]
  unmatchedSourceCount: number
}

/**
 * Match rows from a paired spreadsheet (both source + target columns mapped)
 * against existing source cells by canonical ref. Returns the same shape as
 * EBibleMatchResult so the caller can reuse the conflict-resolution UI.
 */
export function matchPairedRowsToSourceCells(
  mappedRows: MappedRow[],
  sourceCells: MatchableSourceCell[],
): PairedMatchResult {
  // Build lookup by canonicalRef → source cell (first wins on dup)
  const byRef = new Map<string, MatchableSourceCell>()
  for (const cell of sourceCells) {
    if (cell.canonicalRef && !byRef.has(cell.canonicalRef)) {
      byRef.set(cell.canonicalRef, cell)
    }
  }

  const matched: MatchedCell[] = []
  const orphans: { ref: string; text: string }[] = []
  const matchedRefs = new Set<string>()

  for (const row of mappedRows) {
    const cell = row.ref ? byRef.get(row.ref) : undefined
    if (!cell) {
      if (row.ref) orphans.push({ ref: row.ref, text: row.translated })
      continue
    }
    // AQU-2473: a blank translation is no translation. Pairing it made an
    // empty "incoming" text, which showed as a conflict on a line that already
    // had one, and Select all + Import then replaced that translation with
    // nothing (with Target translation left on "ignore", every row). The file
    // review has always refused this: a blank spreadsheet cell must never
    // clear an existing translation. The line is left unmatched, so it is
    // counted with the lines this file has nothing for.
    // AQU-2487 (review, Nov 9): the same check settles a reference that is on
    // two rows with the first one blank: the first row WITH a translation
    // takes the line.
    if (row.translated.trim().length === 0) continue
    // AQU-2487 (import sweep, Nov 2): a reference that appears twice gives its
    // line the first row only. Both rows used to be listed, ticked together,
    // and written onto the same line. The second is counted as unmatched, as
    // the file review does ("This reference appears twice").
    if (matchedRefs.has(row.ref)) {
      orphans.push({ ref: row.ref, text: row.translated })
      continue
    }
    matchedRefs.add(row.ref)
    const currentText = cell.translated ?? ""
    const parentId = resolveTargetCommitParent({
      targetEventId: cell.targetEventId,
      sourceEventId: cell.sourceEventId,
    }) ?? ""
    matched.push({
      cellId: cell.cellId,
      fileId: cell.fileId,
      incomingText: row.translated,
      currentText,
      hasConflict: currentText.trim().length > 0,
      parentId,
      ref: row.ref,
    })
  }

  const unmatchedSourceCount = sourceCells.filter(
    (c) => c.canonicalRef && !matchedRefs.has(c.canonicalRef),
  ).length

  return { matched, orphans, unmatchedSourceCount }
}
