import { describe, expect, it } from "vitest"
import type { ParallelMatch } from "@/lib/sync/parallels-read"
import {
  buildParallelPairs,
  comparableTranslation,
  parallelRefLabel,
  parallelState,
  primaryParallel,
  similarityPercent,
  splitParallels,
  withLocalTranslations,
} from "./parallel-state"

function match(over: Partial<ParallelMatch> = {}): ParallelMatch {
  return {
    cellId: "sam-22-7",
    fileId: "2sa",
    sourceText: "In my distress I called upon the LORD",
    targetText: "En mi angustia invoqué al SEÑOR",
    validated: false,
    canonicalRef: "2SA 22:7",
    similarity: 0.92,
    ...over,
  }
}

describe("parallelState", () => {
  it("offers the parallel's translation to an empty verse", () => {
    expect(parallelState("", match())).toBe("reuse")
    expect(parallelState("   ", match())).toBe("reuse")
  })

  it("calls matching wording the same, ignoring tags and spacing", () => {
    expect(parallelState("En mi  angustia <b>invoqué</b> al SEÑOR ", match())).toBe("same")
  })

  it("flags two translations that differ", () => {
    expect(parallelState("En mi aflicción llamé al SEÑOR", match())).toBe("differs")
  })

  it("waits on a parallel that is not translated", () => {
    expect(parallelState("En mi angustia", match({ targetText: "" }))).toBe("pending")
    expect(parallelState("", match({ targetText: "" }))).toBe("pending")
  })
})

describe("splitParallels and primaryParallel", () => {
  const exactEmpty = match({ cellId: "a", similarity: 1, targetText: "" })
  const close = match({ cellId: "b", similarity: 0.8 })
  const loose = match({ cellId: "c", similarity: 0.61 })

  it("splits at the 75% floor", () => {
    const { parallels, similar } = splitParallels([exactEmpty, close, loose])
    expect(parallels.map((m) => m.cellId)).toEqual(["a", "b"])
    expect(similar.map((m) => m.cellId)).toEqual(["c"])
  })

  it("names a translated parallel ahead of a closer empty one", () => {
    expect(primaryParallel([exactEmpty, close, loose])?.cellId).toBe("b")
    expect(primaryParallel([exactEmpty, loose])?.cellId).toBe("a")
  })

  it("names nothing when every match is below the floor", () => {
    expect(primaryParallel([loose])).toBeNull()
    expect(primaryParallel([])).toBeNull()
  })
})

describe("labels", () => {
  it("never shows a near-copy as 100%", () => {
    expect(similarityPercent(1)).toBe(100)
    expect(similarityPercent(0.998)).toBe(99)
    expect(similarityPercent(0.924)).toBe(92)
  })

  it("names a verse by its address, then by its file", () => {
    const files = (id: string) => (id === "2sa" ? "2 Samuel" : undefined)
    expect(parallelRefLabel(match(), files, "another file")).toBe("2SA 22:7")
    expect(parallelRefLabel(match({ canonicalRef: null }), files, "another file")).toBe("2 Samuel")
    expect(parallelRefLabel(match({ canonicalRef: " ", fileId: "x" }), files, "another file")).toBe("another file")
  })

  it("does not name a verse by an opaque id", () => {
    const opaque = match({ canonicalRef: "0193a1b2-aaaa-7bbb-8ccc-0123456789ab" })
    expect(parallelRefLabel(opaque, () => "2 Samuel", "another file")).toBe("2 Samuel")
  })

  it("strips tags and collapses whitespace for comparison", () => {
    expect(comparableTranslation(" a <i>b</i>\n c ")).toBe("a b c")
    expect(comparableTranslation(null)).toBe("")
  })
})

describe("buildParallelPairs", () => {
  const cells = [
    { id: "p2", fileId: "psa", translated: "El SEÑOR es mi roca" },
    { id: "p6", fileId: "psa", translated: "" },
    { id: "p7", fileId: "psa", translated: "La tierra tembló" },
    { id: "p9", fileId: "psa", translated: "" },
    { id: "p10", fileId: "psa", translated: "Sin paralelo" },
  ]
  const found: Record<string, ParallelMatch[]> = {
    p2: [match({ cellId: "s2", targetText: "El SEÑOR es mi roca", similarity: 1 })],
    p6: [match({ cellId: "s7" })],
    p7: [match({ cellId: "s8", targetText: "La tierra se estremeció" })],
    p9: [match({ cellId: "s10", targetText: "" })],
  }

  it("groups each pair by what there is to do about it", () => {
    const pairs = buildParallelPairs(cells, (id) => found[id])
    expect(pairs.map((p) => [p.cellId, p.group])).toEqual([
      ["p2", "consistent"],
      ["p6", "untranslated"],
      ["p7", "different"],
    ])
  })

  it("lists a pair inside one file once, from its first verse", () => {
    const inFile = [
      { id: "a", fileId: "psa", translated: "uno" },
      { id: "b", fileId: "psa", translated: "dos" },
    ]
    const both: Record<string, ParallelMatch[]> = {
      a: [match({ cellId: "b", fileId: "psa", targetText: "dos" })],
      b: [match({ cellId: "a", fileId: "psa", targetText: "uno" })],
    }
    const pairs = buildParallelPairs(inFile, (id) => both[id])
    expect(pairs.map((p) => p.cellId)).toEqual(["a"])
  })
})

describe("withLocalTranslations", () => {
  it("shows what the editor holds now for a verse of the open file", () => {
    const stale = [match({ cellId: "b", fileId: "psa", targetText: "" }), match({ cellId: "s", fileId: "2sa" })]
    const fresh = withLocalTranslations(stale, "psa", (id) => (id === "b" ? "nuevo" : undefined))
    expect(fresh.map((m) => m.targetText)).toEqual(["nuevo", "En mi angustia invoqué al SEÑOR"])
  })

  it("returns the same array when nothing changed", () => {
    const list = [match()]
    expect(withLocalTranslations(list, "psa", () => "x")).toBe(list)
  })
})
