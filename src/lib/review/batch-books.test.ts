import { describe, expect, it } from "vitest"
import { parseTextFormat } from "@/lib/parsers/parse-text-formats"
import { listBatchBooks } from "./batch-books"

describe("listBatchBooks", () => {
  it("keeps book files, in canonical order, and drops a file with no book code", () => {
    expect(listBatchBooks([
      { id: "notes", name: "Notes", bookCode: null },
      { id: "mat", name: "Matthew.usfm", bookCode: "MAT" },
      { id: "gen", name: "Genesis.usfm", bookCode: "gen" },
      { id: "plain", name: "Minutes" },
    ]).map((book) => book.name)).toEqual(["Genesis", "Matthew"])
  })

  it("names both files when one book was imported twice", () => {
    const books = listBatchBooks([
      { id: "a", name: "Jonah (draft)", bookCode: "JON" },
      { id: "b", name: "Jonah (final)", bookCode: "JON" },
    ])
    expect(books.map((book) => book.name)).toEqual(["Jonah (draft)", "Jonah (final)"])
  })

  it("falls back to file name for scripture-capable files without stored bookCode, without matching non-scripture files", () => {
    const books = listBatchBooks([
      { id: "rut", name: "ruth-mini.usfm", type: "usfm", bookCode: null },
      { id: "chr", name: "1CH", type: "codex" },
      { id: "mat", name: "40-MAT.usfm", hasScriptureContent: true, bookCode: "   " },
      { id: "act-md", name: "ACT.md", type: "md" },
      { id: "job-vtt", name: "JOB.vtt", type: "vtt" },
    ])
    expect(books).toEqual([
      { id: "rut", bookCode: "RUT", name: "Ruth" },
      { id: "chr", bookCode: "1CH", name: "1 Chronicles" },
      { id: "mat", bookCode: "MAT", name: "Matthew" },
    ])
  })

  it("lists a plain USFM upload whose filename does not name its book via the parser's emitted bookCode", () => {
    const [parsed] = parseTextFormat({
      fileType: "usfm",
      name: "draft-1.usfm",
      text: "\\id rut\n\\c 1\n\\v 1 In the days when the judges ruled.\n",
    })
    expect(listBatchBooks([{ id: "f1", name: parsed.name, type: "usfm", bookCode: parsed.bookCode }])).toEqual([
      { id: "f1", bookCode: "RUT", name: "Ruth" },
    ])
  })
})
