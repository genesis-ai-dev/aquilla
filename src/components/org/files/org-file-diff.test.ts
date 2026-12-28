import { describe, expect, it } from "vitest"
import {
  computeOrgFileVersionDiff,
  exportCellsToPlainPreview,
} from "./org-file-diff"

function encode(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

describe("org-file-diff", () => {
  it("computes added, updated, removed, and unchanged counts for USFM and Markdown files", async () => {
    const usfmV1 = [
      "\\id GEN Genesis",
      "\\c 1",
      "\\p",
      "\\v 1 In the beginning God created the heavens.",
      "\\v 2 The earth was formless.",
      "\\v 3 God said let there be light.",
    ].join("\n")
    const usfmV2 = [
      "\\id GEN Genesis",
      "\\c 1",
      "\\p",
      "\\v 1 In the beginning God created the heavens.",
      "\\v 2 The earth was formless and void.",
      "\\v 4 God saw that the light was good.",
    ].join("\n")

    const usfmDiff = await computeOrgFileVersionDiff(
      encode(usfmV1),
      "GEN.usfm",
      encode(usfmV2),
      "GEN.usfm",
    )

    expect(usfmDiff.parseable).toBe(true)
    expect(usfmDiff.summary.added).toBe(1)
    expect(usfmDiff.summary.updated).toBe(1)
    expect(usfmDiff.summary.removed).toBe(1)
    expect(usfmDiff.summary.unchanged).toBe(false)
    expect(usfmDiff.changes.updatedCells[0]).toMatchObject({
      previous: "The earth was formless.",
      text: "The earth was formless and void.",
    })
    expect(usfmDiff.changes.addedCells.some((c) => c.text.includes("light was good"))).toBe(true)
    expect(usfmDiff.changes.removedCells.some((c) => c.text.includes("let there be light"))).toBe(true)

    const mdV1 = "# Title\n\nStays.\n\nOld line."
    const mdV2 = "# Title\n\nStays.\n\nNew line."
    const mdDiff = await computeOrgFileVersionDiff(
      encode(mdV1),
      "Brief.md",
      encode(mdV2),
      "Brief.md",
    )
    expect(mdDiff.parseable).toBe(true)
    expect(mdDiff.summary.unchanged).toBe(false)
    expect(mdDiff.summary.added).toBeGreaterThanOrEqual(1)
    expect(mdDiff.summary.removed).toBeGreaterThanOrEqual(1)
  })

  it("marks identical files as unchanged", async () => {
    const bytes = encode("Line one\nLine two\n")
    const diff = await computeOrgFileVersionDiff(bytes, "notes.txt", bytes.slice(0), "notes.txt")
    expect(diff.summary.unchanged).toBe(true)
    expect(diff.summary.added).toBe(0)
    expect(diff.summary.updated).toBe(0)
    expect(diff.summary.removed).toBe(0)
  })

  it("maps export preview DTOs into CellData with canonical refs and hidden flags", () => {
    const cells = exportCellsToPlainPreview(
      [
        {
          id: "c1",
          source: "Hello",
          sourceHtml: null,
          translated: "Bonjour",
          translatedHtml: "<p>Bonjour</p>",
          type: "verse",
          canonicalRef: "LUK 1:1",
          hidden: false,
          metadata: { paragraphStart: true },
        },
      ],
      "pf-1",
    )

    expect(cells).toHaveLength(1)
    expect(cells[0]?.id).toBe("c1")
    expect(cells[0]?.translated).toBe("Bonjour")
    expect(cells[0]?.globalReferences).toEqual(["LUK 1:1"])
    expect(cells[0]?.status).toBe("unvalidated")
    expect(cells[0]?.metadata).toEqual({ paragraphStart: true })
  })
})
