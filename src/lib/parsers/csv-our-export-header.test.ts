// AQU-1311 / AQU-2593, question 124 (option 4): our CSV/TSV exports keep the
// apostrophe they put before =, +, -, @, tab or CR (the spreadsheet formula
// guard). An import drops that apostrophe only when the file is one of ours,
// recognised by the exact header row one of our exporters writes. A file
// without our header keeps every apostrophe it has.
import { describe, expect, it } from "vitest"
import { exportCsv } from "@/lib/export/exporters/csv"
import { exportTsv } from "@/lib/export/exporters/tsv"
import { exportMetadataCsv } from "@/lib/export/exporters/metadata-csv"
import { isOurExportHeader } from "@/lib/export/exporters/csv-safety"
import { exportConceptsCsv, importConceptsCsv } from "@/lib/terminology/csv"
import { progressRowsToCsv } from "@/lib/progress/progress-csv"
import { planRowsToCsv } from "@/lib/progress/plan-csv"
import { commentThreadsToCsv } from "@/lib/comments/comments-csv"
import { manifestCsv, notExportedCsv, sharedLinesCsv } from "@/lib/export/as-heard/write"
import { applyDeclarativeRecipe } from "@/lib/import/ai-recipe"
import type { CellData } from "@/hooks/useCells"
import { parseCsvBilingual, parseCsvRows } from "./csv-bilingual"
import { parseCsvToSheet } from "./spreadsheet"
import { parseTextFormat } from "./parse-text-formats"

function makeCell(overrides: Partial<CellData>): CellData {
  return {
    id: "cell-1",
    fileId: "file-1",
    original: "Hello world",
    translated: "Bonjour monde",
    context: "",
    group: "GEN 1:1",
    type: "text",
    status: "unvalidated",
    validationStatus: "none",
    activeValidators: [],
    validationHistory: [],
    history: [],
    threads: [],
    ...overrides,
  }
}

const firstRow = (text: string) => parseCsvRows(text)[0]

describe("q124: every CSV/TSV exporter's header row is recognised as ours", () => {
  it("each exporter's real output, empty, opens with a header the import recognises", async () => {
    const outputs: Record<string, string> = {
      "file CSV": await exportCsv([]).text(),
      "file TSV": await exportTsv([]).text(),
      "voice and camera CSV": await exportMetadataCsv([]).text(),
      "glossary CSV": exportConceptsCsv([]),
      "progress CSV": progressRowsToCsv([]),
      "plan CSV": planRowsToCsv([], 0),
      "comments CSV": commentThreadsToCsv([]),
      "audio manifest": manifestCsv([], { trackColumn: false }),
      "audio manifest, with tracks": manifestCsv([], { trackColumn: true }),
      "audio manifest, Clips": manifestCsv([], { trackColumn: false, alsoLines: true }),
      "audio manifest, Clips with tracks": manifestCsv([], { trackColumn: true, alsoLines: true }),
      "audio shared lines": sharedLinesCsv([]),
      "audio not exported": notExportedCsv([]),
    }
    for (const [name, text] of Object.entries(outputs)) {
      expect(isOurExportHeader(firstRow(text)), name).toBe(true)
    }
  })

  it("a hand-made header is not ours, even one close to ours", () => {
    for (const row of [["source", "target"], ["id", "source", "target", "notes"], ["ID", "Source", "Target"], ["reference", "source", "target"]]) {
      expect(isOurExportHeader(row), row.join(",")).toBe(false)
    }
  })

  it("our header survives a spreadsheet's resave: BOM, spaces around a name, empty trailing cells", () => {
    expect(isOurExportHeader(["﻿id", "source", "target"])).toBe(true)
    expect(isOurExportHeader([" id ", "source ", "target"])).toBe(true)
    expect(isOurExportHeader(["id", "source", "target", "", ""])).toBe(true)
  })
})

describe("q124: our export round-trips exactly (the apostrophe is dropped)", () => {
  const LINES = [
    { group: "L1", original: "=SUM(A1)", translated: "'=SUM(A1)" },
    { group: "L2", original: "- Hello", translated: "@Narrator" },
  ]
  const cells = LINES.map((l, i) => makeCell({ id: `c${i}`, ...l }))

  for (const [name, exporter, ext] of [["CSV", exportCsv, "csv"], ["TSV", exportTsv, "tsv"]] as const) {
    it(`${name}: export keeps the guard, every reader gives the text back`, async () => {
      const text = await exporter(cells).text()
      expect(text).toContain("'=SUM(A1)")
      expect(text).toContain("''=SUM(A1)")
      expect(parseCsvToSheet(text, `x.${ext}`).rows.slice(1)).toEqual(LINES.map((l) => [l.group, l.original, l.translated]))
      expect(parseCsvBilingual(text).map((s) => s.translated)).toEqual(LINES.map((l) => l.translated))
      expect(parseTextFormat({ fileType: ext, text, name: `x.${ext}` })[0].strings.map((s) => s.original)).toEqual(LINES.map((l) => l.original))
    })
  }

  it("with a BOM in front (a spreadsheet's UTF-8 save)", async () => {
    const text = "﻿" + (await exportCsv(cells).text())
    expect(parseCsvToSheet(text, "x.csv").rows[1]).toEqual(["L1", "=SUM(A1)", "'=SUM(A1)"])
  })

  it("the glossary export", () => {
    const csv = exportConceptsCsv([{ id: "a", sourceTerm: "=SUM(A1)", renderings: [{ rendering: "- ism", status: "preferred" }], notes: "@note", status: "active", createdAt: "2026-11-27T00:00:00.000Z" }])
    const [concept] = importConceptsCsv(csv)
    expect([concept.sourceTerm, concept.renderings[0].rendering, concept.notes]).toEqual(["=SUM(A1)", "- ism", "@note"])
  })
})

describe("q124: a hand-made file keeps its apostrophe", () => {
  const CSV = "source,target\nTotal,'=SUM(A1)\n'- dash,'@home\n"

  it("the sheet reader (paired, spreadsheet and column-mapping imports)", () => {
    expect(parseCsvToSheet(CSV, "mine.csv").rows.slice(1)).toEqual([["Total", "'=SUM(A1)"], ["'- dash", "'@home"]])
    expect(parseCsvToSheet(CSV.replace(/,/g, "\t"), "mine.tsv").rows[1]).toEqual(["Total", "'=SUM(A1)"])
  })

  it("the source import and the shared text-format parse (client and Agent API)", () => {
    expect(parseCsvBilingual(CSV).map((s) => [s.original, s.translated])).toEqual([["Total", "'=SUM(A1)"], ["'- dash", "'@home"]])
    expect(parseTextFormat({ fileType: "csv", text: CSV, name: "mine.csv" })[0].strings[0].translated).toBe("'=SUM(A1)")
  })

  it("a headerless file", () => {
    expect(parseCsvToSheet("Total,'=SUM(A1)\n", "mine.csv").rows).toEqual([["Total", "'=SUM(A1)"]])
  })

  it("the glossary import", () => {
    const [concept] = importConceptsCsv("term,rendering\n'=SUM(A1),'- ism\n")
    expect([concept.sourceTerm, concept.renderings[0].rendering]).toEqual(["'=SUM(A1)", "'- ism"])
  })

  it("the AI recipe's delimited read", () => {
    const result = applyDeclarativeRecipe(
      "source,target\nTotal,'=SUM(A1)\n",
      {
        category: "scripture",
        confidence: 1,
        rationale: "",
        recipe: { kind: "declarative", version: 1, config: { recordMode: "delimited", delimiter: ",", hasHeader: true, sourceField: "source", targetField: "target" } },
      } as unknown as Parameters<typeof applyDeclarativeRecipe>[1],
    )
    expect(result[0].translated).toBe("'=SUM(A1)")
  })

  it("an .xlsx without our header", async () => {
    const { buildXlsx } = await import("@/lib/export/xlsx-write")
    const { parseXlsxToSheets } = await import("./spreadsheet")
    const blob = await buildXlsx([{ name: "Sheet1", headers: ["source", "target"], rows: [[{ value: "Total" }, { value: "'=SUM(A1)" }]] }])
    const [sheet] = await parseXlsxToSheets(await blob.arrayBuffer())
    expect(sheet.rows[1]).toEqual(["Total", "'=SUM(A1)"])
  })
})

describe("q124 (accepted): a file with our header but edited by hand still drops the apostrophe", () => {
  it("someone types '=SUM(A1) into our exported file: it reads back as =SUM(A1)", () => {
    const csv = "id,source,target\nL1,Total,'=SUM(A1)\n"
    expect(parseCsvToSheet(csv, "ours.csv").rows[1]).toEqual(["L1", "Total", "=SUM(A1)"])
  })
})
