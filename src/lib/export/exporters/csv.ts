// Bilingual CSV exporter: RFC 4180-compliant. Fields are quoted only when they
// contain a comma, double-quote, newline or tab (AQU-1311: a tab too, so a
// reader that takes the file for tab-separated never splits a field).
// SWARM-TODO(export): lossy — inline markup (bold, italics, footnote markers)
// is stripped; only plain text values are emitted.
import type { CellData } from "@/hooks/useCells"
import { effectiveSourceText } from "@/lib/cell-text"
import { neutralizeFormulaLeader } from "./csv-safety"
import { BILINGUAL_CSV_HEADER } from "./csv-headers"

function csvField(value: string): string {
  const safe = neutralizeFormulaLeader(value)
  if (safe.includes('"') || safe.includes(",") || safe.includes("\n") || safe.includes("\r") || safe.includes("\t")) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

export function exportCsv(cells: CellData[]): Blob {
  const header = BILINGUAL_CSV_HEADER.join(",")
  const rows = cells.map((c) => {
    const id = csvField(c.group || c.id)
    const src = csvField(effectiveSourceText(c))
    const tgt = csvField(c.translated)
    return `${id},${src},${tgt}`
  })
  return new Blob([[header, ...rows].join("\r\n")], { type: "text/csv;charset=utf-8" })
}
