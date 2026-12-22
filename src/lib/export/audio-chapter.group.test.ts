import { describe, it, expect } from "vitest"
import {
  chapterFileStem,
  groupAudioByChapter,
  previewAudioByChapter,
} from "./audio-chapter"
import { buildAsHeardList } from "./as-heard/list"
import { MAIN } from "./as-heard/test-lines"
import type { CellData } from "@/hooks/useCells"

// AQU-2488 (Sam, Nov 9): By chapter is the Mix, split at chapters. This module
// only says which lines belong to which chapter (every line, recorded or not,
// in the file's order) and names the files; the list of what plays when
// places the takes.

function cell(over: Partial<CellData>): CellData {
  return {
    id: "c", fileId: "f", original: "", translated: "", context: "", group: "",
    type: "verse", status: "unvalidated", validationStatus: "none",
    activeValidators: [], validationHistory: [], history: [], threads: [], ...over,
  }
}

const withTake = (id: string, ref: string, extra: Partial<CellData> = {}): CellData =>
  cell({
    id,
    group: ref,
    selectedAudioId: `a-${id}`,
    attachments: { [`a-${id}`]: { url: `frontier-audio://a-${id}.wav`, type: "audio/wav", durationMs: 1000 } },
    ...extra,
  })

describe("groupAudioByChapter", () => {
  it("buckets verses by chapter, in the order the file plays them", () => {
    // AQU-2488: an export is what Play plays, and Play plays the file's own
    // order. (The old stitch sorted a chapter's verses by number.)
    const groups = groupAudioByChapter([
      withTake("v3", "MAT 1:3"),
      withTake("v1", "MAT 1:1"),
      withTake("v2", "MAT 1:2"),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe("MAT 1")
    expect(groups[0]!.cellIds).toEqual(["v3", "v1", "v2"])
  })

  it("keeps chapters apart, in the order they come in the file", () => {
    // AQU-2488: first appearance, not chapter number (the files are named by
    // chapter, so a zip's listing still sorts).
    const groups = groupAudioByChapter([
      withTake("c2v1", "JHN 2:1"),
      withTake("c1v2", "JHN 1:2"),
      withTake("c1v1", "JHN 1:1"),
    ])
    expect(groups.map((g) => g.key)).toEqual(["JHN 2", "JHN 1"])
    expect(groups[0]!.cellIds).toEqual(["c2v1"])
    expect(groups[1]!.cellIds).toEqual(["c1v2", "c1v1"])
  })

  it("lists every line of the chapter, recorded or not", () => {
    // AQU-2488: what an unrecorded verse becomes is the list's to say (left
    // out and closed up following the recordings, unless kept as silence).
    const groups = groupAudioByChapter([
      withTake("v1", "MAT 1:1"),
      cell({ id: "v2", group: "MAT 1:2" }),
      withTake("v3", "MAT 1:3"),
    ])
    expect(groups[0]!.cellIds).toEqual(["v1", "v2", "v3"])
  })

  it("collects cells without a canonical ref into one file-shaped group", () => {
    const groups = groupAudioByChapter([
      withTake("a", "", { group: "", startTime: 20 }),
      withTake("b", "", { group: "", startTime: 5 }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe("__file__")
    // Grouping keeps the file's order; where each take plays is the list's.
    expect(groups[0]!.cellIds).toEqual(["a", "b"])
  })

  it("keeps a line added under a verse in that verse's chapter, right after it", () => {
    // AQU-1759: John 6:5 split at its quotation so the quote has its own
    // voice. The quote row carries no verse address; read as "no verse", its
    // take left the chapter and the chapter played without the speech.
    const added = (id: string) => withTake(id, "", { metadata: { aquillaOrigin: { kind: "user-insert", version: 1 } } })
    const groups = groupAudioByChapter([
      withTake("v4", "JHN 6:4"),
      withTake("v5", "JHN 6:5"),
      added("v5-quote"),
      withTake("v6", "JHN 6:6"),
      // An imported row with no address is still not a verse's.
      withTake("loose", ""),
    ])
    expect(groups.map((g) => g.key)).toEqual(["JHN 6", "__file__"])
    expect(groups[0]!.cellIds).toEqual(["v4", "v5", "v5-quote", "v6"])
  })

  it("ships the recording, not the generated voice, when a line has both", () => {
    // The same take every other export ships: a cell with both a recording
    // and a generated voice still prefers the take.
    const recorded = cell({
      id: "v1",
      group: "MAT 1:1",
      selectedAudioId: "take",
      selectedGeneratedVoiceAudioId: "gen",
      attachments: {
        take: { url: "frontier-audio://take.wav", type: "audio/wav", durationMs: 1000 },
        gen: { url: "frontier-audio://gen.wav", type: "audio/wav", durationMs: 1000 },
      },
    })
    const [part] = groupAudioByChapter([recorded])
    const list = buildAsHeardList({ cells: [recorded], timing: "recordings", tracks: [MAIN], lineIds: new Set(part!.cellIds) })
    expect(list.clips.map((c) => c.audioId)).toEqual(["take"])
  })
})

describe("chapter headings", () => {
  const heading = (id: string, extra: Partial<CellData> = {}): CellData =>
    withTake(id, "", { type: "heading", group: "", ...extra })

  it("leaves headings out of the chapter file unless asked", () => {
    const groups = groupAudioByChapter([
      heading("title"),
      withTake("v1", "GEN 1:1"),
      withTake("v2", "GEN 1:2"),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe("GEN 1")
    expect(groups[0]!.cellIds).toEqual(["v1", "v2"])
  })

  it("stitches a heading ahead of the verses that follow it", () => {
    // Source order, the order the editor hands the export: the chapter title,
    // then its verses, with a section heading between them, then the next chapter.
    const groups = groupAudioByChapter(
      [
        heading("title"),
        withTake("v1", "GEN 1:1"),
        heading("section"),
        withTake("v2", "GEN 1:2"),
        heading("next"),
        withTake("c2", "GEN 2:1"),
      ],
      { includeChapterHeadings: true },
    )
    expect(groups.map((g) => g.key)).toEqual(["GEN 1", "GEN 2"])
    expect(groups[0]!.cellIds).toEqual(["title", "v1", "section", "v2"])
    expect(groups[1]!.cellIds).toEqual(["next", "c2"])
  })

  it("uses an explicit chapter label on the heading when the cell still has one", () => {
    const groups = groupAudioByChapter(
      [heading("title", { group: "MAT 3" }), withTake("v1", "MAT 3:1")],
      { includeChapterHeadings: true },
    )
    expect(groups[0]!.cellIds).toEqual(["title", "v1"])
  })
})

describe("previewAudioByChapter", () => {
  it("counts recorded verses and still-missing verses", () => {
    const preview = previewAudioByChapter([
      withTake("v1", "MAT 1:1"),
      cell({ id: "v2", group: "MAT 1:2" }),
      withTake("v3", "MAT 2:1"),
    ])
    expect(preview).toEqual({ chapterCount: 2, clipCount: 2, missingCount: 1 })
  })

  it("AQU-2488: counts a verse recorded only on an added track, and no chapter nothing is recorded in", () => {
    const voice2 = { id: "trk-voice2", slot: "trk-voice2", name: "Voices 2", layer: false }
    const preview = previewAudioByChapter(
      [
        cell({
          id: "v1", group: "MAT 1:1", selectedBySlot: { "trk-voice2": "a-x" },
          attachments: { "a-x": { url: "frontier-audio://a-x.wav", type: "audio/wav", slot: "trk-voice2", durationMs: 1000 } },
        }),
        cell({ id: "v2", group: "MAT 2:1" }),
      ],
      { tracks: [MAIN, voice2] },
    )
    expect(preview).toEqual({ chapterCount: 1, clipCount: 1, missingCount: 1 })
  })
})

describe("chapterFileStem", () => {
  it("names a scripture chapter MAT_1", () => {
    const [group] = groupAudioByChapter([withTake("v1", "MAT 1:1")])
    expect(chapterFileStem(group!)).toBe("MAT_1")
  })

  it("names a file with no refs stitched", () => {
    const [group] = groupAudioByChapter([withTake("a", "")])
    expect(chapterFileStem(group!)).toBe("stitched")
  })
})
