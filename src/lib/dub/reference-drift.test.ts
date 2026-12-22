import { describe, expect, it } from "vitest"

import { linesChangedSincePull, newPairsForUnpaired } from "./reference-drift"
import type { CueLinkPlan } from "@/lib/timeline/cue-links"

const sub = (id: string, translated: string) => [id, { id, translated }] as const

describe("linesChangedSincePull", () => {
  const textForCue = new Map([["d1", ["s1"]], ["d2", ["s2"]], ["d3", ["s3"]], ["d4", ["s4"]]])
  const subtitles = new Map([sub("s1", "Hola amigo"), sub("s2", "Buenos días"), sub("s3", "Vamos"), sub("s4", "")])

  it("counts lines whose reference text moved on since the pull, whether or not the line was edited", () => {
    const pulled = new Map([["d1", "Hola"], ["d2", "Buenos días"], ["d3", "Vámonos"], ["d4", "Adiós"]])
    const lines = [
      { id: "d1", translated: "Hola" }, // untouched, reference changed → counts
      { id: "d2", translated: "Buenos días" }, // reference unchanged
      { id: "d3", translated: "Vámonos ya" }, // edited, reference changed → counts
      { id: "d4", translated: "Adiós" }, // reference emptied: nothing to pull again
    ]
    expect(linesChangedSincePull({ lines, pulled, textForCue, subtitles })).toEqual(["d1", "d3"])
  })

  it("untouchedOnly: only lines still holding what was pulled (what the card's Pull again refills)", () => {
    const pulled = new Map([["d1", "Hola"], ["d3", "Vámonos"]])
    const lines = [{ id: "d1", translated: "Hola" }, { id: "d3", translated: "Vámonos ya" }]
    expect(linesChangedSincePull({ lines, pulled, textForCue, subtitles, untouchedOnly: true })).toEqual(["d1"])
  })

  it("a line never pulled, or emptied since, never counts", () => {
    const lines = [{ id: "d1", translated: "Hola" }, { id: "d3", translated: "" }]
    expect(linesChangedSincePull({ lines, pulled: new Map([["d3", "Vámonos"]]), textForCue, subtitles })).toEqual([])
  })
})

describe("newPairsForUnpaired", () => {
  const plan = (textCellId: string, cueCellId: string): CueLinkPlan => ({ textCellId, cueCellId, confidence: 0.9, basis: "words" })
  const link = (fromCellId: string, toCellId: string) => ({ fromCellId, toCellId })

  it("only pairs two lines that both have no pair", () => {
    const wanted = [plan("s1", "d1"), plan("s2", "d2"), plan("s3", "d3"), plan("s1", "d3")]
    // s2/d2 paired differently by hand; s3 and d3 are lines with no pair.
    const current = [link("s1", "d1"), link("s2", "d9"), link("s8", "d2")]
    expect(newPairsForUnpaired(wanted, current).map((p) => `${p.textCellId}-${p.cueCellId}`)).toEqual(["s3-d3"])
  })

  it("a line paired by hand to another line never gets a second pair, from either side", () => {
    // d5 was paired by hand to s9; s5 by hand to d8. The matcher wants s5-d5
    // and s6-d5 and s5-d6: each would give a hand-paired line a second partner.
    const wanted = [plan("s5", "d5"), plan("s6", "d5"), plan("s5", "d6")]
    const current = [link("s9", "d5"), link("s5", "d8")]
    expect(newPairsForUnpaired(wanted, current)).toEqual([])
  })

  it("a line whose partner the reference lost counts again", () => {
    // s2 was removed from the reference: the pairing view drops it, so d2 is unpaired.
    const wanted = [plan("s1", "d1"), plan("s3", "d2")]
    expect(newPairsForUnpaired(wanted, [link("s1", "d1")]).map((p) => p.cueCellId)).toEqual(["d2"])
  })

  it("nothing when every wanted pair is held", () => {
    expect(newPairsForUnpaired([plan("s1", "d1")], [link("s1", "d1")])).toEqual([])
  })
})
