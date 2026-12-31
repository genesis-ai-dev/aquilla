// AQU-2924: what a speech run knows about a line it reaches late.
import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { injectOptimisticAudioAttachment } from "./audio-attachments-bus"
import { followLine, readOpenLines, type LineNow } from "./live-line"

const line = (over: Partial<CellData> = {}) => ({
  id: "c1", fileId: "f1", original: "", translated: "hola",
  selectedAudioId: "audio-c1-1.webm", attachments: { "audio-c1-1.webm": { url: "u", type: "audio", slot: "recording" } }, ...over,
}) as unknown as CellData
const record = (fileId: string, audioId: string) => injectOptimisticAudioAttachment(fileId, "c1", {
  audioId, url: "u", slot: "recording", mimeType: null, voiceId: null, referenceAudioId: null, durationMs: 1, label: null, trimStartMs: null, trimEndMs: null,
} as never)

describe("a followed line", () => {
  it("keeps the last words of its own language once another is open", () => {
    let now: LineNow | "gone" | null = { cell: line(), text: "hola" }
    const f = followLine(line(), { read: () => now, lane: "es" })
    now = { cell: line(), text: "hola a todos" }
    expect(f.text()).toBe("hola a todos")
    now = null
    expect(f.text()).toBe("hola a todos")
    expect(f.gone()).toBe(false)
    now = "gone"
    expect(f.gone()).toBe(true)
    f.stop()
  })

  it("takes a recording made with its file open for a person's choice, not one made in another language", () => {
    let now: LineNow | null = { cell: line(), text: "hola" }
    const f = followLine(line(), { read: () => now, lane: "es" })
    now = null
    record("f1", "audio-c1-other-language.webm")
    expect(f.putBack("recording")).toBeUndefined()
    expect(f.holds("recording", "audio-c1-1.webm")).toBe(true)
    f.stop()

    now = { cell: line(), text: "hola" }
    const g = followLine(line(), { read: () => now, lane: "es" })
    record("f1", "audio-c1-mine.webm")
    now = null
    expect(g.putBack("recording")).toBe("audio-c1-mine.webm")
    expect(g.holds("recording", "audio-c1-1.webm")).toBe(false)
    g.stop()
  })

  it("measures a person's choice against the take the run itself just made", () => {
    const f = followLine(line(), { read: () => null })
    f.made("audio-c1-tts.mp3")
    injectOptimisticAudioAttachment("f1", "c1", { audioId: "audio-c1-tts.mp3", url: "u", slot: "recording" } as never)
    expect(f.putBack("recording")).toBeUndefined()
    expect(f.lastMade()).toBe("audio-c1-tts.mp3")
    expect(f.cell().attachments?.["audio-c1-tts.mp3"]?.url).toBe("u")
    f.stop()
  })
})

describe("reading a line in the file and language the run began in", () => {
  const place = () => {
    const at = { file: "f1", lane: "es", shownLane: "es", settled: true, shown: "f1", cell: line() as CellData | null, owner: "f1" }
    const read = readOpenLines({
      file: () => at.file, lane: () => at.lane, shownLane: () => at.shownLane, settled: () => at.settled, shownFile: () => at.shown,
      owner: () => (at.cell ? { fileId: at.owner, cell: at.cell } : null), heardWords: () => "subtitle words",
    })
    return { at, read: (fileId = "f1") => read({ id: "c1", fileId }) }
  }

  it("reads it as it is now", () => {
    const { at, read } = place()
    at.cell = line({ translated: "hola a todos" })
    // Also while the file refreshes, or can't: the line is there to read.
    at.settled = false
    expect(read()).toMatchObject({ text: "hola a todos" })
  })

  it("knows nothing of it with another language or file open, even one with the same line in it", () => {
    const lane = place()
    lane.at.lane = "fr"
    expect(lane.read()).toBeNull()
    const switching = place()
    switching.at.shownLane = "fr"
    expect(switching.read()).toBeNull()
    const file = place()
    Object.assign(file.at, { file: "f2", shown: "f2", owner: "f2", cell: line({ fileId: "f2" }) })
    expect(file.read()).toBeNull()
  })

  it("calls it gone only once the file's lines are all in", () => {
    const { at, read } = place()
    at.cell = null
    expect(read()).toBe("gone")
    at.settled = false
    expect(read()).toBeNull()
    Object.assign(at, { settled: true, shown: "f0" })
    expect(read()).toBeNull()
  })

  it("reads a heard line's words from its subtitles, and never calls one gone", () => {
    const { at, read } = place()
    Object.assign(at, { owner: "cues", cell: line({ fileId: "cues" }) })
    expect(read("cues")).toMatchObject({ text: "subtitle words" })
    at.cell = null
    expect(read("cues")).toBeNull()
  })
})
