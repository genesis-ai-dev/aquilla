// A file's references: the files a person added, one-way; and the files that
// show it. An import's link is not a reference (Sam, Dec 8).
import { describe, expect, it } from "vitest"

import { addableReferences, fileReferences, shouldLinkOnAdd, withoutReference, withReference } from "./file-references"

type F = { id: string; role: string; anchorFileId?: string; references?: string[] }
const subs: F = { id: "0001", role: "source" }
const dub: F = { id: "0002", role: "audio-cues", anchorFileId: "0001" }
const companion: F = { id: "0004", role: "timeline-content", anchorFileId: "0001" }
const plain: F = { id: "0005", role: "source" }
const script: F = { id: "0006", role: "source" }

describe("fileReferences", () => {
  it("an import's link (the anchor) is no reference, either way", () => {
    const files = [subs, dub, plain]
    expect(fileReferences(dub, files)).toEqual({ refersTo: [], referredBy: [] })
    expect(fileReferences(subs, files)).toEqual({ refersTo: [], referredBy: [] })
    expect(fileReferences(null, files)).toEqual({ refersTo: [], referredBy: [] })
  })

  it("added references in the order added, one-way, from any file", () => {
    const open = { ...plain, references: ["0006", "0001"] }
    const files = [subs, open, script]
    expect(fileReferences(open, files).refersTo).toEqual([script, subs])
    // The added file is referred to by the open one, and shows nothing itself.
    expect(fileReferences(script, files)).toEqual({ refersTo: [], referredBy: [open] })
  })

  it("lists who refers to a file newest first", () => {
    const a = { ...dub, references: ["0001"] }
    const b = { ...script, references: ["0001"] }
    expect(fileReferences(subs, [subs, a, b]).referredBy).toEqual([b, a])
  })

  it("a deleted, unlisted, foreign or self reference just isn't there", () => {
    const open = { ...plain, references: ["gone", "0004", "0005", "0001"] }
    expect(fileReferences(open, [subs, companion, open]).refersTo).toEqual([subs])
  })
})

describe("adding and removing", () => {
  it("offers every other listed file not already shown", () => {
    const open = { ...dub, references: ["0005"] }
    expect(addableReferences(open, [subs, open, companion, plain, script]).map((f) => f.id)).toEqual(["0001", "0006"])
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

describe("shouldLinkOnAdd (Sam, Dec 11: Add a reference links like Link with a reference file)", () => {
  it("links when the file added is the first reference, for someone who may pair", () => {
    expect(shouldLinkOnAdd({ referenceCount: 0, mayLink: true, hasCueSibling: false })).toBe(true)
  })
  it("only adds a second reference, without permission to pair, or beside a cue sibling", () => {
    expect(shouldLinkOnAdd({ referenceCount: 1, mayLink: true, hasCueSibling: false })).toBe(false)
    expect(shouldLinkOnAdd({ referenceCount: 0, mayLink: false, hasCueSibling: false })).toBe(false)
    expect(shouldLinkOnAdd({ referenceCount: 0, mayLink: true, hasCueSibling: true })).toBe(false)
  })
})
