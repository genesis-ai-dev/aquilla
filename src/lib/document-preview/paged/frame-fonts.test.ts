import { describe, expect, it } from "vitest"
import type { OrgFontDto } from "../../../../shared/org-fonts"
import { createFrameFonts } from "./frame-fonts"
import type { PagedFace } from "./formats"

function font(postScriptName: string, family: string, style: string): OrgFontDto {
  return { id: postScriptName, postScriptName, family, style, byteSize: 4, sha256: "", uploadedAt: "" }
}

interface MadeFace {
  family: string
  descriptors?: FontFaceDescriptors
}

/** A document whose frame has a FontFace constructor and a font set, which the test environment lacks. */
function frameDocument(): { doc: Document; made: MadeFace[]; set: Set<unknown> } {
  const made: MadeFace[] = []
  const set = new Set<unknown>()
  class FakeFontFace {
    readonly family: string
    constructor(family: string, _source: ArrayBuffer, descriptors?: FontFaceDescriptors) {
      this.family = family
      made.push({ family, descriptors })
    }
    load(): Promise<this> {
      return Promise.resolve(this)
    }
  }
  const doc = document.implementation.createHTMLDocument("frame")
  Object.defineProperty(doc, "defaultView", { value: { FontFace: FakeFontFace } })
  Object.defineProperty(doc, "fonts", { value: { add: (face: unknown) => set.add(face), delete: (face: unknown) => set.delete(face) } })
  return { doc, made, set }
}

describe("createFrameFonts", () => {
  it("loads the library's file for each face once, and reports the faces it has no file for", async () => {
    const { doc, made, set } = frameDocument()
    const fetched: string[] = []
    const fonts = createFrameFonts(doc, {
      list: async () => [
        font("MinionPro-Regular", "Minion Pro", "Regular"),
        font("MinionPro-BoldIt", "Minion Pro", "Bold Italic"),
        font("Broken-Regular", "Broken", "Regular"),
      ],
      bytes: async (entry) => {
        fetched.push(entry.postScriptName)
        if (entry.family === "Broken") throw new Error("gone")
        return new ArrayBuffer(4)
      },
    })
    const faces: PagedFace[] = [
      { id: 0, family: "Minion Pro", style: "Regular", ligatures: true },
      // The same file with ligatures off is a second face, not a second download.
      { id: 1, family: "Minion Pro", style: "Regular", ligatures: false },
      { id: 2, family: "Anything", style: "Odd", ligatures: true, postScriptName: "MinionPro-BoldIt" },
      { id: 3, family: "Broken", style: "Regular", ligatures: true },
      { id: 4, family: "Myriad Pro", style: "Semibold", ligatures: true },
    ]

    expect(await fonts.load(faces)).toBe(true)
    expect(fetched.sort()).toEqual(["Broken-Regular", "MinionPro-BoldIt", "MinionPro-Regular"])
    expect(made).toEqual([
      { family: "Minion Pro/Regular", descriptors: { weight: "400", style: "normal" } },
      { family: "Anything/Odd", descriptors: { weight: "400", style: "normal" } },
    ])
    expect(set.size).toBe(2)
    expect(fonts.status().map((status) => [status.face.id, status.source])).toEqual([
      [0, "library"], [1, "library"], [2, "library"], [3, "missing"], [4, "missing"],
    ])
    expect([0, 3, 4].map((id) => fonts.isMissing(id))).toEqual([false, true, true])

    // Asked again, nothing it already has is fetched or added twice.
    fetched.length = 0
    expect(await fonts.load(faces.slice(0, 3))).toBe(false)
    expect(fetched).toEqual([])

    fonts.destroy()
    expect(set.size).toBe(0)
  })

  it("draws in fallbacks when the library cannot be read", async () => {
    const { doc, set } = frameDocument()
    const fonts = createFrameFonts(doc, {
      list: () => Promise.reject(new Error("403")),
      bytes: () => Promise.reject(new Error("never asked")),
    })
    expect(await fonts.load([{ id: 0, family: "Minion Pro", style: "Regular", ligatures: true }])).toBe(false)
    expect(fonts.isMissing(0)).toBe(true)
    expect(set.size).toBe(0)
  })
})
