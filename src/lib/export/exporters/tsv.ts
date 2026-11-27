// Bilingual TSV exporter: id⇥source⇥target, one row per cell.
// RFC-4180-compatible quoting: fields containing double-quotes, tabs,
// carriage-returns, or newlines are wrapped in double-quotes with internal
// double-quotes doubled (""). Simple fields (no special chars) are emitted
// bare so that consumers that don't handle RFC-4180 quoting still work.
// SWARM-TODO(export): lossy — inline markup (bold, italics, footnote markers)
// is stripped; only plain text values are emitted.
import type { CellData } from "@/hooks/useCells"
import { effectiveSourceText } from "@/lib/cell-text"
import { neutralizeFormulaLeader } from "./csv-safety"
import { BILINGUAL_CSV_HEADER } from "./csv-headers"

/**
 * Quote a TSV field per RFC-4180 if it contains any character that would
 * otherwise corrupt tab-delimited parsing: double-quote, tab, CR, or LF.
 * Plain fields are returned unchanged.
 */
function tsvField(value: string): string {
  const safe = neutralizeFormulaLeader(value)
  if (safe.includes('"') || safe.includes("\t") || safe.includes("\r") || safe.includes("\n")) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

export function exportTsv(cells: CellData[]): Blob {
  const header = BILINGUAL_CSV_HEADER.join("\t")
  const rows = cells.map((c) => {
    const id = tsvField(c.group || c.id)
    const src = tsvField(effectiveSourceText(c))
    const tgt = tsvField(c.translated)
    return `${id}\t${src}\t${tgt}`
  })
  return new Blob([[header, ...rows].join("\n")], { type: "text/tab-separated-values;charset=utf-8" })
}
