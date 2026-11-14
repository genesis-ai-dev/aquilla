// AQU-1311: the CSV/TSV export prefixes a field that starts with =, +, -, @,
// tab or CR with an apostrophe (formula-injection guard, AQU-1281). Reading a
// CSV or TSV back must drop that one apostrophe, so export → import gives back
// the text that was exported, on every reader: the source import
// (parseCsvBilingual, also what the sync worker's Agent API parse runs through
// parseTextFormat) and the sheet readers behind the paired, spreadsheet and
// column-mapping imports (parseCsvToSheet).
import { describe, it, expect } from "vitest"
import { exportCsv } from "@/lib/export/exporters/csv"
import { exportTsv } from "@/lib/export/exporters/tsv"
import type { CellData } from "@/hooks/useCells"
import { parseCsvBilingual } from "./csv-bilingual"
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

// One line per character the export neutralizes, on both sides.
const LINES: Array<{ group: string; original: string; translated: string }> = [
  { group: "L1", original: "= sign first", translated: '=HYPERLINK("http://example.com","x")' },
  { group: "L2", original: "+1 more", translated: "+ plus" },
  { group: "L3", original: "- Hello", translated: "- Bonjour" },
  { group: "L4", original: "@mention", translated: "@SUM(A1)" },
  { group: "L5", original: "\tindented", translated: "\ttabbed" },
  { group: "L6", original: "\rcarriage", translated: "\rretour" },
  { group: "-intro", original: "plain", translated: "simple" },
  // A line that really starts with an apostrophe before a guarded character.
  { group: "L7", original: "'- quoted dash", translated: "''= two" },
]

const CELLS = LINES.map((l, i) => makeCell({ id: `c${i}`, ...l }))

const FORMATS = [
  { name: "CSV", fileType: "csv" as const, exporter: exportCsv },
  { name: "TSV", fileType: "tsv" as const, exporter: exportTsv },
]

describe("AQU-1311: export then import gives back the exported lines", () => {
  for (const { name, fileType, exporter } of FORMATS) {
    it(`${name}: the sheet reader returns every field exactly as it was`, async () => {
      const text = await exporter(CELLS).text()
      // The export still carries the guard.
      expect(text).toContain("'- Bonjour")
      const rows = parseCsvToSheet(text, `x.${fileType}`).rows
      expect(rows[0]).toEqual(["id", "source", "target"])
      expect(rows.slice(1)).toEqual(LINES.map((l) => [l.group, l.original, l.translated]))
    })

    it(`${name}: the source import returns the lines (after its usual trim)`, async () => {
      const text = await exporter(CELLS).text()
      const strings = parseCsvBilingual(text)
      expect(strings.map((s) => [s.group, s.original, s.translated])).toEqual(
        LINES.map((l) => [l.group, l.original.trim(), l.translated.trim()]),
      )
    })

    it(`${name}: the shared text-format parse (client and Agent API) returns the lines`, async () => {
      const text = await exporter(CELLS).text()
      const [result] = parseTextFormat({ fileType, text, name: `x.${fileType}` })
      expect(result.strings.map((s) => s.translated)).toEqual(LINES.map((l) => l.translated.trim()))
    })
  }
})

describe("AQU-1311: only the export's apostrophe is dropped", () => {
  it("keeps an apostrophe that is not followed by a character the export guards", () => {
    const csv = "id,source,target\nL1,'Tis the season,'Tis la saison\nL2,' spaced,'\n"
    expect(parseCsvToSheet(csv, "x.csv").rows[1]).toEqual(["L1", "'Tis the season", "'Tis la saison"])
    expect(parseCsvToSheet(csv, "x.csv").rows[2]).toEqual(["L2", "' spaced", "'"])
    const strings = parseCsvBilingual(csv)
    expect(strings[0].original).toBe("'Tis the season")
    expect(strings[0].translated).toBe("'Tis la saison")
  })

  it("drops only one of two leading apostrophes", () => {
    const csv = "id,source,target\nL1,''- Bonjour,''=1+1\n"
    expect(parseCsvToSheet(csv, "x.csv").rows[1]).toEqual(["L1", "'- Bonjour", "'=1+1"])
    const tsv = "id\tsource\ttarget\nL1\t''- Bonjour\t''@x\n"
    expect(parseCsvToSheet(tsv, "x.tsv").rows[1]).toEqual(["L1", "'- Bonjour", "'@x"])
    const strings = parseCsvBilingual(csv)
    expect(strings[0].original).toBe("'- Bonjour")
    expect(strings[0].translated).toBe("'=1+1")
  })
})

describe("AQU-1311 (review): a TSV of ordinary prose, with more commas than tabs, still reads as a TSV", () => {
  const PROSE = [
    { group: "GEN 1:1", original: "In the beginning, God created the heavens, the earth, and all that is in them.", translated: "- Au commencement, Dieu créa les cieux, la terre, et tout ce qu’ils contiennent." },
    { group: "GEN 1:2", original: "Now the earth was formless, empty, and dark, and the Spirit hovered.", translated: "La terre était informe, vide, et sombre, et l’Esprit planait." },
  ]
  const cells = PROSE.map((l, i) => makeCell({ id: `p${i}`, ...l }))

  it("the shared text-format parse (client and Agent API) returns every line", async () => {
    const tsv = await (await exportTsv(cells)).text()
    const strings = parseTextFormat({ fileType: "tsv", text: tsv, name: "prose.tsv" })[0].strings
    expect(strings.map((s) => [s.original, s.translated])).toEqual(PROSE.map((l) => [l.original, l.translated]))
  })

  it("the sheet reader returns every field exactly as it was", async () => {
    const tsv = await (await exportTsv(cells)).text()
    const rows = parseCsvToSheet(tsv, "prose.tsv").rows
    expect(rows.slice(1).map((r) => r.slice(1, 3))).toEqual(PROSE.map((l) => [l.original, l.translated]))
  })
})

describe("AQU-1311 (review): the export's exact output", () => {
  it("guards a value that starts with apostrophes before a guarded character with one more apostrophe", async () => {
    const csv = await (await exportCsv([makeCell({ id: "q", group: "Q1", original: "'- quoted", translated: "- dash" })])).text()
    expect(csv.split(/\r?\n/)[1]).toBe("Q1,''- quoted,'- dash")
  })
})

describe("AQU-1311 (review): a CSV of ours saved as .xlsx in Excel", () => {
  it("drops the export's apostrophe from cell text, and keeps a cell's own", async () => {
    const { buildXlsx } = await import("@/lib/export/xlsx-write")
    const { parseXlsxToSheets } = await import("./spreadsheet")
    const blob = await buildXlsx([{ name: "Sheet1", headers: ["id", "source", "target"], rows: [[{ value: "L1" }, { value: "'Tis the season" }, { value: "'- Bonjour" }]] }])
    const [sheet] = await parseXlsxToSheets(await blob.arrayBuffer())
    expect(sheet.rows[1]).toEqual(["L1", "'Tis the season", "- Bonjour"])
  })
})

describe("AQU-1311 (check): a file that says it is tab-separated is split on tabs unless no line has a tab between two fields", () => {
  const prose = [
    ["GEN 1:1", "In the beginning, God created the heavens, the earth, and all.", "Au commencement, Dieu créa les cieux, la terre, et tout."],
    ["GEN 1:2", "Now the earth was formless, empty, and dark, and deep.", "La terre était informe, vide, et sombre, et profonde."],
  ]
  it("a comma-separated file named .tsv still reads", () => {
    const text = "id,source,target\nL1,Hello,Bonjour\nL2,World,Monde\n"
    expect(parseCsvToSheet(text, "x.tsv").rows).toEqual([["id", "source", "target"], ["L1", "Hello", "Bonjour"], ["L2", "World", "Monde"]])
    expect(parseTextFormat({ fileType: "tsv", text, name: "x.tsv" })[0].strings.map((s) => s.translated)).toEqual(["Bonjour", "Monde"])
  })
  it("a TSV with a title line above it stays tab-separated", () => {
    const text = ["Glossary, English to French", "source\ttarget", "Hello, friend\tBonjour, ami", "Good night\tBonne nuit"].join("\n") + "\n"
    expect(parseCsvToSheet(text, "glossary.tsv").rows.slice(1)).toEqual([["source", "target"], ["Hello, friend", "Bonjour, ami"], ["Good night", "Bonne nuit"]])
  })
})

describe("AQU-1311 (second check): files dev read right still read right", () => {
  it("a headerless comma CSV with a Word tab in every row stays comma-separated", () => {
    const text = ["L0,Hello 0,Bon\tjour 0", "L1,Hello 1,Bon\tjour 1", "L2,Hello 2,Bon\tjour 2"].join("\n") + "\n"
    expect(parseCsvToSheet(text, "x.csv").rows).toEqual([["L0", "Hello 0", "Bon\tjour 0"], ["L1", "Hello 1", "Bon\tjour 1"], ["L2", "Hello 2", "Bon\tjour 2"]])
  })
  it("a one-column file where one line holds a tab keeps that line whole", () => {
    // As a spreadsheet writes it: a line with a comma in it is quoted.
    const text = ['"In the beginning, God created"', "And God said", "Let there be\tlight", '"And there was light, and it was good"', "Evening"].join("\n") + "\n"
    expect(parseCsvToSheet(text, "x.csv").rows.map((r) => r.length)).toEqual([1, 1, 1, 1, 1])
  })
  it("a TSV whose untranslated rows drop their trailing tab stays tab-separated", () => {
    const text = ["source\ttarget", "One, two\tUn, deux", "Three, four", "Five, six", "Seven, eight"].join("\n") + "\n"
    expect(parseCsvToSheet(text, "x.tsv").rows[1]).toEqual(["One, two", "Un, deux"])
  })
})

describe("AQU-1311 (check): our own CSV export quotes a tab", () => {
  it("a field holding a tab is quoted, so even a reader told it is a TSV keeps the field whole", async () => {
    const csv = await (await exportCsv([makeCell({ id: "t", group: "T1", original: "Bon\tjour", translated: "Hel\tlo" })])).text()
    expect(csv.split(/\r?\n/)[1]).toBe('T1,"Bon\tjour","Hel\tlo"')
    expect(parseCsvToSheet(csv, "renamed.tsv").rows[1]).toEqual(["T1", "Bon\tjour", "Hel\tlo"])
  })
})

describe("AQU-1311 (check): the count ignores tabs and commas inside quoted fields", () => {
  it("our own CSV with several tabs inside its cells reads back whole", async () => {
    const cells = [0, 1, 2].map((i) => makeCell({ id: `m${i}`, group: `M${i}`, original: `a\tb\tc\td ${i}`, translated: `w\tx\ty\tz ${i}` }))
    const csv = await (await exportCsv(cells)).text()
    expect(parseCsvToSheet(csv, "x.csv").rows.slice(1)).toEqual([0, 1, 2].map((i) => [`M${i}`, `a\tb\tc\td ${i}`, `w\tx\ty\tz ${i}`]))
  })
})
