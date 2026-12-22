// What each file delivers — its own Delivers over its language's (question
// 276, Sam, Dec 10) — and the rows' own bars (COMEANDSEE slice 2, board 77 B).
import { describe, expect, it } from "vitest"

import type { FileReference } from "@/lib/parsers/types"
import type { FileStats } from "@/lib/progress/file-summary-progress"
import { fileDelivers, ownDelivers, ownDeliversFileProgress, ownRowStats, pairFileProgress } from "./file-delivers"

const file = (over: Partial<FileReference>): FileReference => ({
  id: "x", name: "x", type: "vtt", createdAt: "2026-12-05T00:00:00.000Z", cellCount: 0, ...over,
})
const subtitles = file({ id: "0193-sub", name: "207 · Subtitles" })
const dub = file({ id: "0194-dub", name: "207 · Dub", role: "audio-cues", anchorFileId: "0193-sub" })
const lone = file({ id: "0190-206", name: "206" })
const FILES = [lone, subtitles, dub]

describe("fileDelivers", () => {
  it("a file with no Delivers of its own delivers its language's", () => {
    expect(fileDelivers(lone, "audio")).toBe("audio")
    expect(fileDelivers(lone, null)).toBeNull()
    expect(fileDelivers(dub, "text")).toBe("text")
    expect(fileDelivers(null, "text_and_audio")).toBe("text_and_audio")
  })

  it("a file's own Delivers wins over its language's, for any file", () => {
    expect(fileDelivers({ ...lone, delivers: "audio" }, "text")).toBe("audio")
    expect(fileDelivers({ ...subtitles, delivers: "text" }, "text_and_audio")).toBe("text")
    expect(fileDelivers({ ...dub, delivers: "text_and_audio" }, null)).toBe("text_and_audio")
  })

  it("reads a cleared or unknown stored value as none of its own", () => {
    expect(ownDelivers({ delivers: null })).toBeNull()
    expect(fileDelivers({ delivers: "video" as never }, "text")).toBe("text")
  })
})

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

  it("a Dub set to Text and audio draws both halves; its Subtitles file keeps the language's", () => {
    const rows = pairFileProgress(planned, own, [lone, subtitles, { ...dub, delivers: "text_and_audio" }], null, "audio")
    expect(rows.get("0194-dub")).toMatchObject({
      delivers: "text_and_audio", textTranslated: 11, textValidated: 0, recorded: 96, audioValidated: 80, translated: 96, validated: 0,
    })
    expect(rows.get("0193-sub")?.delivers).toBe("audio")
  })

  it("a Subtitles file with its own Delivers does not pass it to its Dub", () => {
    // The plan row already counts the Subtitles file by its own Text.
    const plannedOwn = new Map<string, FileStats>([["0193-sub", { total: 805, translated: 690, validated: 443, delivers: "text" }]])
    const rows = pairFileProgress(plannedOwn, own, [lone, { ...subtitles, delivers: "text" }, dub], null, "audio")
    expect(rows.get("0193-sub")).toEqual({ total: 805, translated: 690, validated: 443, delivers: "text" })
    expect(rows.get("0194-dub")?.delivers).toBe("audio")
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
    expect(ownRowStats({ total: 10, translated: 0, validated: 0, recorded: 12, audioValidated: 11 }, "audio")).toMatchObject({ recorded: 10, audioValidated: 10 })
  })
})

describe("every file counted by its own Delivers (question 276)", () => {
  const own = new Map<string, FileStats>([
    ["a", { total: 100, translated: 80, validated: 40, recorded: 30, audioValidated: 20 }],
    ["b", { total: 50, translated: 50, validated: 50, recorded: 0, audioValidated: 0 }],
  ])
  // A Text language: each row is its text figures.
  const text = new Map<string, FileStats>([
    ["a", { total: 100, translated: 80, validated: 40, recorded: 30, audioValidated: 20, delivers: "text" }],
    ["b", { total: 50, translated: 50, validated: 50, delivers: "text" }],
  ])
  const files = [file({ id: "a", delivers: "audio" }), file({ id: "b" })]

  it("re-shapes a file set to Audio in a Text language from its own figures", () => {
    const rows = ownDeliversFileProgress(text, own, files)
    expect(rows.get("a")).toEqual({ total: 100, translated: 30, validated: 20, recorded: 30, audioValidated: 20, delivers: "audio" })
    expect(rows.get("b")).toBe(text.get("b"))
  })

  it("leaves the open file's live entry, and rows already counted that way", () => {
    expect(ownDeliversFileProgress(text, own, files, "a").get("a")).toBe(text.get("a"))
    const audio = new Map<string, FileStats>([["a", { total: 100, translated: 30, validated: 20, delivers: "audio" }]])
    expect(ownDeliversFileProgress(audio, own, files).get("a")).toBe(audio.get("a"))
  })

  it("re-shapes a file set to Text in an Audio language to its text", () => {
    const audio = new Map<string, FileStats>([["b", { total: 50, translated: 0, validated: 0, recorded: 0, audioValidated: 0, delivers: "audio" }]])
    const rows = ownDeliversFileProgress(audio, own, [file({ id: "b", delivers: "text" })])
    expect(rows.get("b")).toEqual({ total: 50, translated: 50, validated: 50, delivers: "text" })
  })
})
