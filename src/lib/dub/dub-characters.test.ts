// COMEANDSEE slice 1 (Q106, board 82 E): a Dub line takes its linked subtitles'
// character and camera only where it has none. Real 207 values: the cue file
// names every speaker but carries no camera.
import { describe, expect, it } from "vitest"

import type { CellData } from "@/hooks/useCells"
import { planInheritedCharacters } from "./dub-characters"

type Cell = Pick<CellData, "id" | "metadata" | "cameraState" | "startTime">
const sub = (id: string, name: string | null, camera: CellData["cameraState"], at: number): Cell => ({
  id, startTime: at, cameraState: camera, metadata: name ? { cast_name: name } : undefined,
})
const cue = (id: string, name: string | null, camera?: CellData["cameraState"]): Cell => ({
  id, startTime: 0, cameraState: camera, metadata: name ? { cast_name: name } : undefined,
})

const SUBS = new Map<string, Cell>([
  ["682", sub("682", "SIMON", "mixed", 2315.4)],
  ["683", sub("683", "SIMON", "mixed", 2317.5)],
  ["684", sub("684", "SIMON", "on", 2319.5)],
  ["697-2", sub("697-2", "MATTHEW", "on", 2374.2)],
  ["700", sub("700", "JESUS", "off", 2379.8)],
  ["66s", sub("66s", "BIG JAMES", "on", 263.0)],
  ["two-a", sub("two-a", "MARY", "on", 10)],
  ["two-b", sub("two-b", "JESUS", "on", 11)],
])
const LINKS = new Map<string, string[]>([
  ["702", ["697-2"]],
  ["706", ["700"]],
  ["693", ["684", "682", "683"]],
  ["66", ["66s"]],
  ["both", ["two-a", "two-b"]],
])

describe("planInheritedCharacters", () => {
  it("keeps the Dub's own name and takes only the camera it lacks", () => {
    const out = planInheritedCharacters({
      dubLines: [cue("702", "MATTHEW"), cue("706", "JESUS")],
      textForCue: LINKS,
      subtitles: SUBS,
    })
    expect(out).toEqual([
      { cellId: "702", castName: "MATTHEW", cameraState: "on" },
      { cellId: "706", castName: "JESUS", cameraState: "off" },
    ])
  })

  it("merges a joined line's cameras by the app's cue rule: differing → mixed", () => {
    const out = planInheritedCharacters({ dubLines: [cue("693", "SIMON")], textForCue: LINKS, subtitles: SUBS })
    expect(out).toEqual([{ cellId: "693", castName: "SIMON", cameraState: "mixed" }])
  })

  it("never overwrites a conflicting name: the Dub's own sheet stands (Q106)", () => {
    const out = planInheritedCharacters({ dubLines: [cue("66", "JOHN")], textForCue: LINKS, subtitles: SUBS })
    expect(out).toEqual([{ cellId: "66", castName: "JOHN", cameraState: "on" }])
  })

  it("takes the name too when the Dub line has none", () => {
    const out = planInheritedCharacters({ dubLines: [cue("702", null)], textForCue: LINKS, subtitles: SUBS })
    expect(out).toEqual([{ cellId: "702", castName: "MATTHEW", cameraState: "on" }])
  })

  it("does not invent a 'MARY / JESUS' character; that line is left for the picker (Q105)", () => {
    expect(planInheritedCharacters({ dubLines: [cue("both", null)], textForCue: LINKS, subtitles: SUBS })).toEqual([])
  })

  it("writes nothing for a line that already has both, or has no link (background, cue 34)", () => {
    expect(planInheritedCharacters({
      dubLines: [cue("702", "MATTHEW", "off"), cue("34", "SIMON")],
      textForCue: LINKS,
      subtitles: SUBS,
    })).toEqual([])
  })
})
