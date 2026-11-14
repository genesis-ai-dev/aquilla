// AQU-500: pure CSV serializer for the per-file progress breakdown table in
// ProjectOverview. Kept separate from the component so the RFC-4180 escaping
// logic (commas/quotes/newlines in file names) gets direct unit coverage
// without rendering React.

import { neutralizeFormulaLeader } from "@/lib/export/exporters/csv-safety"

/** One row of the exported progress table — mirrors the columns visible on screen. */
export interface ProgressCsvRow {
  name: string
  filledCount: number
  approvedCount: number
  cellCount: number
  wordCount: number
}

const CSV_HEADER = ["File", "Filled", "Approved", "Total cells", "Word count"] as const

/**
 * RFC-4180 field escaping: a field is wrapped in double quotes (with any
 * embedded double quote doubled) whenever it contains a comma, double quote,
 * or newline (CR or LF) — the characters that would otherwise break the
 * column/row boundaries a spreadsheet parses on paste/import.
 */
export function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

/**
 * Join one row's fields into an RFC-4180 line. Exported so every CSV surface
 * in the app shares this escaping rather than re-deriving it — the AQU-1392
 * analysis report is the second caller.
 *
 * AQU-1281 / AQU-2593: every string field goes through the shared
 * spreadsheet formula guard first, so a file name or comment typed as
 * `=HYPERLINK(...)` is read by the person who opens the export, not executed
 * by their spreadsheet. RFC-4180 quoting protects the parser's column
 * boundaries and does nothing about formulas (a quoted `"=1+1"` still
 * evaluates), so both are needed, in this order. Numbers pass through
 * untouched — a negative number is not an injection, and quoting it would
 * turn a numeric column into text.
 */
export function toCsvLine(fields: ReadonlyArray<string | number>): string {
  return fields
    .map((f) => (typeof f === "string" ? neutralizeFormulaLeader(f) : String(f)))
    .map(escapeCsvField)
    .join(",")
}

/** RFC-4180 line ending, shared by every CSV surface. */
export const CSV_EOL = "\r\n"

/**
 * Serialize the visible per-file progress rows to a CSV string, header
 * included, CRLF line endings per RFC 4180. Row order is the caller's
 * responsibility — pass rows already sorted/filtered to match what's on
 * screen (see ProjectOverview's AQU-499 `sorted` array).
 */
export function progressRowsToCsv(rows: readonly ProgressCsvRow[]): string {
  const lines = [
    toCsvLine(CSV_HEADER),
    ...rows.map((r) => toCsvLine([r.name, r.filledCount, r.approvedCount, r.cellCount, r.wordCount])),
  ]
  return lines.join("\r\n")
}

/**
 * Sanitize a project name into a filesystem-safe CSV filename. Mirrors the
 * pattern already used for the deliverable bundle download
 * (`src/lib/sync/export-bundle.ts`) so downloaded filenames are consistent
 * across export surfaces.
 */
export function progressCsvFilename(projectName: string): string {
  const safe = projectName.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "")
  return `${safe || "project"}-progress.csv`
}
