import { describe, it, expect } from "vitest"
import { buildCellData } from "./useCells"
import type { CellRow } from "@/lib/sync/cells-read-types"
import { contentHashOf } from "../../db/shared/file-revision"

function row(over: Partial<CellRow>): CellRow {
  return {
    cellId: "c1", side: "source", value: "Hi", valueHtml: null, type: "cue",
    canonicalRef: null, anchorCellId: null, eventId: "e1", sourceEventId: null,
    lastEditor: null, lastEditAt: 0, validated: false, wordCount: 1, ...over,
  }
}

describe("buildCellData timecodes", () => {
  it("maps startMs/endMs to seconds and rebuilds context as a VTT range", () => {
    const cell = buildCellData("c1", row({ startMs: 1500, endMs: 3250 }), undefined, "f1", "u", 1, undefined)
    expect(cell.startTime).toBeCloseTo(1.5)
    expect(cell.endTime).toBeCloseTo(3.25)
    expect(cell.context).toBe("00:00:01.500 --> 00:00:03.250")
  })

  it("leaves context empty and timecodes undefined when absent", () => {
    const cell = buildCellData("c1", row({}), undefined, "f1", "u", 1, undefined)
    expect(cell.startTime).toBeUndefined()
    expect(cell.context).toBe("")
  })

  it("exposes the untouched-machine-draft marker from the target projection", () => {
    const cell = buildCellData(
      "c1",
      row({ side: "source" }),
      row({ side: "target", value: "Borrador", aiDrafted: true }),
      "f1",
      "u",
      1,
      undefined,
    )
    expect(cell.aiDrafted).toBe(true)
  })
})

describe("buildCellData source hash", () => {
  it("pins a media line to its wording and a text line to its value, and never overrides the server's hash", () => {
    const build = (over: Partial<CellRow>) => buildCellData("c1", row(over), undefined, "f1", "u", 1, undefined)
    // A media line's `value` is the file name; the wording is what gets translated.
    expect(build({ value: "clip.mp4", medium: "media", transcription: "Hello there." }).sourceContentHash).toBe(
      contentHashOf("Hello there."),
    )
    expect(build({ value: "Hi" }).sourceContentHash).toBe(contentHashOf("Hi"))
    expect(
      build({ value: "clip.mp4", transcription: "Hello there.", sourceContentHash: "from-server" }).sourceContentHash,
    ).toBe("from-server")
  })
})
