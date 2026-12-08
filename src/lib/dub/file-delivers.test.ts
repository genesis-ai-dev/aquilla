// COMEANDSEE slice 2 (board 77 B): an anchored episode's two rows' own bars,
// each by its language's choice (Sam, Dec 8: Delivers is per language only).
import { describe, expect, it } from "vitest"

import type { FileReference } from "@/lib/parsers/types"
import type { FileStats } from "@/lib/progress/file-summary-progress"
import { dubRowStats, pairFileProgress } from "./file-delivers"

const file = (over: Partial<FileReference>): FileReference => ({
  id: "x", name: "x", type: "vtt", createdAt: "2026-12-05T00:00:00.000Z", cellCount: 0, ...over,
})
const subtitles = file({ id: "0193-sub", name: "207 · Subtitles" })
const dub = file({ id: "0194-dub", name: "207 · Dub", role: "audio-cues", anchorFileId: "0193-sub" })
const lone = file({ id: "0190-206", name: "206" })
const FILES = [lone, subtitles, dub]

describe("the rows' own bars", () => {
  // The files listing (with ?dubs=1): the Subtitles file's text, the Dub's own
  // text and takes. 207: 805 subtitle lines, 670 heard lines.
  const own = new Map<string, FileStats>([
    ["0193-sub", { total: 805, translated: 690, validated: 443, recorded: 0, audioValidated: 0 }],
    ["0194-dub", { total: 670, translated: 11, validated: 0, recorded: 96, audioValidated: 80 }],
    ["0190-206", { total: 700, translated: 700, validated: 630 }],
  ])
  // A language that counts recordings: the plan puts the Dub's audio on the
  // Subtitles row, which is what slice 2 undoes.
  const planned = new Map<string, FileStats>([
    ["0193-sub", { total: 670, translated: 96, validated: 80, recorded: 96, audioValidated: 80, delivers: "audio" }],
    ["0190-206", { total: 700, translated: 0, validated: 0, recorded: 0, audioValidated: 0, delivers: "audio" }],
  ])

  it("each file draws its own lines by what it delivers; the Dub's audio stays on the Dub (B, q247)", () => {
    const rows = pairFileProgress(planned, own, FILES)
    // Its language delivers Audio, and none of the takes are on its own lines.
    expect(rows.get("0193-sub")).toEqual({ total: 805, translated: 0, validated: 0, recorded: 0, audioValidated: 0, delivers: "audio" })
    expect(rows.get("0194-dub")).toEqual({ total: 670, translated: 96, validated: 80, recorded: 96, audioValidated: 80, delivers: "audio" })
    expect(rows.get("0190-206")).toBe(planned.get("0190-206"))
  })

  it("a Subtitles file in a Text language draws its text, as any file does", () => {
    const text = new Map<string, FileStats>([["0193-sub", { total: 805, translated: 690, validated: 443, delivers: "text" }]])
    expect(pairFileProgress(text, own, FILES).get("0193-sub")).toEqual({ total: 805, translated: 690, validated: 443, delivers: "text" })
  })

  it("a Dub has no Delivers of its own: a stored one from before is not read (Dec 8)", () => {
    const rows = pairFileProgress(planned, own, [lone, subtitles, { ...dub, delivers: "text_and_audio" } as typeof dub])
    expect(rows.get("0194-dub")?.delivers).toBe("audio")
    const text = new Map<string, FileStats>([["0193-sub", { total: 805, translated: 690, validated: 443, delivers: "text" }]])
    expect(pairFileProgress(text, own, FILES).get("0194-dub")?.delivers).toBe("text")
  })

  it("leaves the open file's live entry alone", () => {
    const live = { total: 670, translated: 97, validated: 81, recorded: 97, audioValidated: 81, delivers: "audio" as const }
    const rows = pairFileProgress(new Map([...planned, ["0194-dub", live]]), own, FILES, "0194-dub")
    expect(rows.get("0194-dub")).toBe(live)
  })

  it("draws no Dub bar when the server sent no figures for it (an older worker)", () => {
    const rows = pairFileProgress(planned, new Map([["0193-sub", own.get("0193-sub")!]]), FILES)
    expect(rows.has("0194-dub")).toBe(false)
  })

  it("never draws more than the line count", () => {
    expect(dubRowStats({ total: 10, translated: 0, validated: 0, recorded: 12, audioValidated: 11 }, "audio")).toMatchObject({ recorded: 10, audioValidated: 10 })
  })
})
