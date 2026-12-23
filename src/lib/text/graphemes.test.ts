import { afterEach, describe, expect, it, vi } from "vitest"
import { segmentGraphemes, sliceGraphemes } from "./graphemes"

const SAMPLES = ["यीशु प्रभु ने कहा", "ที่นี่กี่น้ำ", "ဘုရားသခင်သည်", "البَدْءِ كَانَ", "ab😀cd👩‍👩‍👧e"]

describe("sliceGraphemes", () => {
  it("cuts plain Latin text exactly where slice does", () => {
    expect(sliceGraphemes("abcdefghij", 5)).toBe("abcde")
    expect(sliceGraphemes("hi", 5)).toBe("hi")
  })

  it.each(SAMPLES)("never ends inside a letter of %s", (text) => {
    const letters = segmentGraphemes(text)
    for (let max = 0; max <= text.length; max++) {
      const cut = sliceGraphemes(text, max)
      expect(cut.length).toBeLessThanOrEqual(max)
      expect(letters.slice(0, segmentGraphemes(cut).length).join("")).toBe(cut)
    }
  })
})

describe("without Intl.Segmenter", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it("keeps marks on their letter and surrogate pairs whole", async () => {
    vi.resetModules()
    vi.stubGlobal("Intl", { ...Intl, Segmenter: undefined })
    const fresh = await import("./graphemes")
    expect(fresh.segmentGraphemes("कि😀")).toEqual(["कि", "😀"])
    expect(fresh.sliceGraphemes("कि", 1)).toBe("")
  })
})
