import { describe, it, expect } from "vitest"
import { createFastBtModel } from "./fastbt-model"
import pairs from "./genesis-fastbt.json"
import { buildGlosserSeeds } from "@/components/project-workspace-helpers"
import type { CellSummary } from "@/hooks/useActiveCellStore"

// Public-domain KJV Cambridge Paragraph Bible and Louis Segond 1910,
// BibleNLP/ebible c531ff2, eng-engkjvcpb and fra-fraLSG, Genesis 1:1–14.
// Verse 13 is the one row without the recurring name in AQU-1351.
const corpus = pairs.filter(p => p.id !== "GEN 1:13")

describe("createFastBtModel", () => {
  it("ties the frequent name to its own span even when function words occur in every pair", async () => {
    const model = createFastBtModel({ pairs: corpus, seeds: [] })
    try {
      for (const row of [pairs[0], pairs[13]]) {
        const reading = await model.predict(row.target, row.id)
        expect(reading?.text).toMatch(/\bgod\b/)
        const name = reading?.words.find(word => word.input === "Dieu")
        expect(name?.selected).toBe("god")
        expect(name?.alternatives).not.toContain("god")
        expect((await model.predict("Dieu", row.id))?.text).toBe("god")
        expect((await model.predict(row.target, row.id, false))?.text).toBe(reading?.text)
      }
    } finally {
      model.dispose()
    }
  })

  it("keeps the original reading separate from ranked phrases and sentence predictions", async () => {
    const examples = "ada ben sam drew eve don kai fay".split(" ").flatMap(person => [
      { target: "tag " + person, source: "when " + person + " saw" },
      { target: "foo " + person, source: person + " runs" },
      { target: "bar " + person, source: "has come near " + person },
    ])
    const model = createFastBtModel({ pairs: examples, seeds: [] })
    try {
      const result = await model.predict("bar tag ada", "new")
      expect(result?.text).toBe("has when ada")
      expect(result?.semantic).toBe("has come near when ada saw")
      expect(result?.sentences.length).toBeGreaterThan(0)
      expect(result?.phrases[0]).toMatchObject({
        input: "bar", output: "has come near", pairedRows: 8, inputRows: 8,
      })
      expect(result?.words.some(w => w.alternatives.length)).toBe(true)
      expect(await model.predict("unseen", "new")).toBeNull()
      expect(await model.predict("123", "new")).toBeNull()
    } finally {
      model.dispose()
    }
  })

  it("holds out a correction with its source but teaches it to other cells", async () => {
    const seeds = buildGlosserSeeds({
      corpusCells: [{ id: "a", translated: "maison" }] as CellSummary[],
      backtranslationCache: new Map(),
      glossCache: new Map([["a", {
        cellId: "a", glossText: "dwelling", forText: "maison",
        targetEventId: "", createdAt: 1,
      }]]),
      terminology: undefined,
      alignmentSeeds: undefined,
    })
    const model = createFastBtModel({
      pairs: [{ id: "a", target: "maison", source: "house" }],
      seeds,
    })
    try {
      expect(await model.predict("maison", "a")).toBeNull()
      expect((await model.predict("maison", "b"))?.text).toBe("dwelling")
      expect(await model.predict("maison", "a")).toBeNull()
    } finally {
      model.dispose()
    }
  })

  it("respects a forbidden alignment inside a phrase and terms without parallel rows", async () => {
    const denied = createFastBtModel({
      pairs, seeds: [{ target: "Dieu", source: "god", weight: -2 }],
    })
    const terms = createFastBtModel({
      pairs: [], seeds: [{ target: "maison", source: "house", weight: 3 }],
    })
    try {
      const result = await denied.predict("Dieu dit", "GEN 1:14")
      expect(result?.text).not.toMatch(/\bgod\b/)
      expect((await terms.predict("maison", "b"))?.text).toBe("house")
    } finally {
      denied.dispose()
      terms.dispose()
    }
  })
})
