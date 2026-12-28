// AQU-2593: the glossary CSV export guards a term that starts with a formula
// character, and the glossary import reads its own export back exactly.
import { describe, expect, it } from "vitest"
import { exportConceptsCsv, importConceptsCsv } from "./csv"
import type { Concept } from "./types"

function concept(sourceTerm: string, rendering: string, notes?: string): Concept {
  return {
    id: sourceTerm,
    sourceTerm,
    renderings: [{ rendering, status: "admitted" }],
    notes,
    status: "active",
    createdAt: "2026-11-14T00:00:00.000Z",
  }
}

function roundTrip(concepts: Concept[]) {
  return importConceptsCsv(exportConceptsCsv(concepts)).map((c) => ({
    sourceTerm: c.sourceTerm,
    renderings: c.renderings,
    notes: c.notes,
  }))
}

function shape(concepts: Concept[]) {
  return concepts.map((c) => ({ sourceTerm: c.sourceTerm, renderings: c.renderings, notes: c.notes }))
}

describe("glossary CSV formula guard (AQU-2593)", () => {
  it("writes a term, rendering and note that start with a formula character with the apostrophe", () => {
    const csv = exportConceptsCsv([concept("- ism", "=ismo", "@see note")])
    expect(csv.split("\n")[1]).toBe("'- ism,'=ismo,admitted,'@see note")
  })

  it("reads back a term starting with each of =, +, -, @ and tab exactly", () => {
    const concepts = [
      concept("- ism", "- ismo", "- a note"),
      concept("+ plus", "+ más", "+ note"),
      concept("=equals", "=igual", "=note"),
      concept("@home", "@casa", "@note"),
      concept("\ttabbed", "\ttabulado", "\tnote"),
    ]
    expect(roundTrip(concepts)).toEqual(shape(concepts))
  })

  it("reads back a term that really starts with an apostrophe exactly", () => {
    const concepts = [concept("'- x", "''= y", "'Tis a note"), concept("'Tis", "'twas")]
    expect(roundTrip(concepts)).toEqual(shape(concepts))
  })

  it("leaves a plain term unchanged on the way out and back", () => {
    const concepts = [concept("faith", "fe", "trust"), concept("well-known", "conocido")]
    const csv = exportConceptsCsv(concepts)
    expect(csv.split("\n").slice(1)).toEqual(["faith,fe,admitted,trust", "well-known,conocido,admitted,"])
    expect(roundTrip(concepts)).toEqual(shape(concepts))
  })

  it("reads back a concept with no renderings and a guarded note", () => {
    const concepts: Concept[] = [{ ...concept("-ism", "x", "=note"), renderings: [] }]
    expect(roundTrip(concepts)).toEqual(shape(concepts))
  })
})
