// COMEANDSEE batch 1 (board 9, M1/D2): the Dub's reference lane and readout,
// on 207-shaped lines: subtitle 85 performed by heard line 19; heard line 693
// joining subtitles 682–684; a heading that takes no number.

import { describe, expect, it } from "vitest"

import {
  heardLineFor,
  pairedSubtitles,
  referenceCardText,
  referenceCells,
  subtitleLinesFromRows,
  subtitleReadout,
} from "./reference-lane"
import type { CueLinkIndex } from "@/lib/sync/cell-links-read"
import type { CellRow } from "@/lib/sync/cells-read-types"

const row = (over: Partial<CellRow> & Pick<CellRow, "cellId" | "side" | "value">): CellRow => ({
  valueHtml: null,
  type: "cue",
  canonicalRef: null,
  anchorCellId: null,
  eventId: "e",
  sourceEventId: null,
  lastEditor: null,
  lastEditAt: 0,
  validated: false,
  wordCount: 0,
  ...over,
})

const rows: CellRow[] = [
  row({ cellId: "h", side: "source", value: "EPISODE 7", type: "heading" }),
  row({ cellId: "s84", side: "source", value: "It's not because…", startMs: 319_100, endMs: 322_300 }),
  row({ cellId: "s85", side: "source", value: "And it's not about the details", startMs: 323_100, endMs: 325_500 }),
  row({ cellId: "s85", side: "target", targetLang: "es", value: "ni se trata de los detalles" }),
  row({ cellId: "s85", side: "target", targetLang: "fr", value: "ni des détails" }),
  row({
    cellId: "s86", side: "source", value: "The details matter, yes,", startMs: 325_600, endMs: 327_800,
    metadata: { aquillaImport: { displayLabel: "697-2" } },
  }),
]

describe("subtitleLinesFromRows", () => {
  const lines = subtitleLinesFromRows(rows, "es")

  it("keeps each line's English, its times and its translation in the open language only", () => {
    expect(lines.get("s85")).toMatchObject({
      original: "And it's not about the details",
      translated: "ni se trata de los detalles",
      startTime: 323.1,
      endTime: 325.5,
    })
    expect(lines.get("s84")?.translated).toBe("")
  })

  it("numbers lines as the text table does: headings take no number, an import's own label wins", () => {
    expect(lines.get("h")?.number).toBe("")
    expect(lines.get("s84")?.number).toBe("1")
    expect(lines.get("s85")?.number).toBe("2")
    expect(lines.get("s86")?.number).toBe("697-2")
  })
})

describe("the reference cards (M1)", () => {
  const lines = subtitleLinesFromRows(rows, "es")
  const cells = referenceCells(lines, "subs")

  it("draws every timed line in film order, read-only data only", () => {
    expect(cells.map((c) => c.id)).toEqual(["s84", "s85", "s86"])
    expect(cells[1]).toMatchObject({ fileId: "subs", cellLabel: "2", startTime: 323.1, endTime: 325.5 })
  })

  it("reads '85 · ni se trata…': number, then the translation, else the English", () => {
    expect(referenceCardText(cells[1])).toBe("2 · ni se trata de los detalles")
    expect(referenceCardText(cells[0])).toBe("1 · It's not because…")
  })
})

describe("pairings: ring, click and readout (D2)", () => {
  const lines = subtitleLinesFromRows(rows, "es")
  const links: CueLinkIndex = {
    textForCue: new Map([["h19", ["s85"]], ["h20", ["s86", "s84"]]]),
    cuesForText: new Map([["s85", ["h19"]], ["s84", ["h20"]], ["s86", ["h21", "h20"]]]),
  }
  const startOf = (id: string) => ({ h19: 323, h20: 327.7, h21: 331.5 } as Record<string, number>)[id]

  it("lists a heard line's subtitles in film order", () => {
    expect(pairedSubtitles("h20", links, lines).map((l) => l.id)).toEqual(["s84", "s86"])
    expect(pairedSubtitles("h99", links, lines)).toEqual([])
    expect(pairedSubtitles(null, links, lines)).toEqual([])
  })

  it("a click on a subtitle selects the first heard line that performs it", () => {
    expect(heardLineFor("s86", links, startOf)).toBe("h20")
    expect(heardLineFor("s85", links, startOf)).toBe("h19")
    expect(heardLineFor("nobody", links, startOf)).toBeNull()
  })

  it("reads one subtitle, or a range from the first's start to the last's end", () => {
    expect(subtitleReadout(pairedSubtitles("h19", links, lines))).toEqual({
      first: "2", last: "2", count: 1, startSec: 323.1, endSec: 325.5,
    })
    expect(subtitleReadout(pairedSubtitles("h20", links, lines))).toEqual({
      first: "1", last: "697-2", count: 2, startSec: 319.1, endSec: 327.8,
    })
    expect(subtitleReadout([])).toBeNull()
  })
})
