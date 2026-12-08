// A file's references: its anchor (older imports) and the files a person added,
// one-way; and the files that show it.
import { describe, expect, it } from "vitest"

import { addableReferences, fileReferences, withoutReference, withReference } from "./file-references"

type F = { id: string; role: string; anchorFileId?: string; references?: string[] }
const subs: F = { id: "0001", role: "source" }
const dub: F = { id: "0002", role: "audio-cues", anchorFileId: "0001" }
const newerDub: F = { id: "0003", role: "audio-cues", anchorFileId: "0001" }
const companion: F = { id: "0004", role: "timeline-content", anchorFileId: "0001" }
const plain: F = { id: "0005", role: "source" }
const script: F = { id: "0006", role: "source" }

describe("fileReferences", () => {
  it("a file with an anchor refers to it; the anchor is referred to by it", () => {
    const files = [subs, dub, plain]
    expect(fileReferences(dub, files)).toEqual({ refersTo: [{ file: subs, anchor: true }], referredBy: [] })
    expect(fileReferences(subs, files)).toEqual({ refersTo: [], referredBy: [dub] })
    expect(fileReferences(plain, files)).toEqual({ refersTo: [], referredBy: [] })
  })

  it("lists the newest first and leaves out unlisted companions", () => {
    expect(fileReferences(subs, [subs, dub, newerDub, companion]).referredBy).toEqual([newerDub, dub])
  })

  it("an anchor missing from the project is no reference", () => {
    expect(fileReferences(dub, [dub]).refersTo).toEqual([])
    expect(fileReferences(null, [subs, dub])).toEqual({ refersTo: [], referredBy: [] })
  })

  it("added references come after the anchor, in the order added, one-way", () => {
    const open = { ...dub, references: ["0006", "0005"] }
    const files = [subs, open, plain, script]
    expect(fileReferences(open, files).refersTo).toEqual([
      { file: subs, anchor: true },
      { file: script, anchor: false },
      { file: plain, anchor: false },
    ])
    // The added file is referred to by the open one, and shows nothing itself.
    expect(fileReferences(script, files)).toEqual({ refersTo: [], referredBy: [open] })
  })

  it("a deleted, unlisted, foreign or self reference just isn't there", () => {
    const open = { ...plain, references: ["gone", "0004", "0005", "0001"] }
    expect(fileReferences(open, [subs, companion, open]).refersTo).toEqual([{ file: subs, anchor: false }])
  })
})

describe("adding and removing", () => {
  it("offers every other listed file not already shown", () => {
    const open = { ...dub, references: ["0005"] }
    expect(addableReferences(open, [subs, open, companion, plain, script]).map((f) => f.id)).toEqual(["0006"])
    expect(addableReferences(companion, [subs, companion])).toEqual([])
  })

  it("adds at the end without repeats, and removes", () => {
    expect(withReference({}, "a")).toEqual(["a"])
    expect(withReference({ references: ["a"] }, "b")).toEqual(["a", "b"])
    expect(withReference({ references: ["a"] }, "a")).toEqual(["a"])
    expect(withoutReference({ references: ["a", "b"] }, "a")).toEqual(["b"])
    expect(withoutReference({}, "a")).toEqual([])
  })
})
