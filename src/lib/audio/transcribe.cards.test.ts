// AQU-2266: a LangQuest version is one take of several cards, each its own
// recording. Transcribing it heard only the first card. It is heard whole, in
// one run, and each word keeps the clock of the card it was said in, so the
// word highlight follows every card, trimmed or taken away since or not.
import "fake-indexeddb/auto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment, WordTiming } from "@/lib/codex-editor/types"

const local = vi.hoisted(() => ({ ids: new Set<string>() }))
vi.mock("./bytes-cache", async () => ({
  ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub,
  audioCacheGet: async (id: string) => (local.ids.has(id) ? new TextEncoder().encode(id) : null),
  audioCachePut: async () => {},
}))
const fetchCellAudio = vi.hoisted(() => vi.fn())
vi.mock("./upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), fetchCellAudio: (...a: unknown[]) => fetchCellAudio(...a),
}))
const attach = vi.hoisted(() => vi.fn(async (_input: unknown) => "evt-1"))
vi.mock("@/lib/sync/events-emit", async (importOriginal) => ({
  InsufficientRoleError: (await importOriginal<typeof import("@/lib/sync/events-emit")>()).InsufficientRoleError,
  emitCellAudioAttach: (input: unknown) => attach(input),
}))

import { __setTranscribeAudioForTests, joinClipPcm, transcribeCellOutcome, type TranscriptionOptions } from "./transcribe"
import { needsTranscription, runTranscribeAll } from "./batch-audio"
import { batchAudioSeconds } from "./zero-shot-batch"
import { clipTag, lineWordTimes, takeWordTimes } from "./take-parts"
import { remapTranscriptTimings } from "./correct-transcript"

const [A, B, C] = ["lq-cell1-t-zz", "lq-cell1-t-mm", "lq-cell1-t-aa"]
const url = (id: string) => `frontier-audio://${id}.wav`
const version = (over: Record<string, Partial<CodexCellAttachment>> = {}): CellData => ({
  id: "cell-1", fileId: "f1", original: "", translated: "one two three four", medium: "text", selectedAudioId: A,
  attachments: Object.fromEntries([C, A, B].map((id) => [id, {
    type: "audio", url: url(id), slot: "recording", durationMs: 2000, cardTs: [A, B, C].indexOf(id), ...(id === A ? {} : { pieceOf: A }), ...over[id],
  }])),
}) as unknown as CellData

const runs: TranscriptionOptions[] = []
const names = (o: TranscriptionOptions) => o.clips!.map((c) => new TextDecoder().decode(c.bytes))
beforeEach(() => {
  local.ids = new Set([A, B, C])
  runs.length = 0
  attach.mockClear()
  fetchCellAudio.mockReset()
  __setTranscribeAudioForTests(async (_bytes, opts) => {
    runs.push(opts!)
    return {
      text: "one two three four",
      chunks: [
        { text: "one", start: 0.2, end: 0.6, clip: 0 }, { text: "two", start: 1, end: 1.4, clip: 0 },
        { text: "three", start: 0.5, end: 0.9, clip: 1 }, { text: "four", start: 0.1, end: 0.5, clip: 2 },
      ],
    }
  })
})
afterEach(() => __setTranscribeAudioForTests(null))

const run = (cell = version()) => transcribeCellOutcome({ cell, session: null, projectId: "p" })
const stored = () => (attach.mock.calls[0][0] as { timings: WordTiming[] }).timings

describe("transcribing a LangQuest version of several cards", () => {
  it("hears every card, in card order, in one run, each by its own trims", async () => {
    expect(await run(version({ [B]: { trimStartMs: 300 } }))).toEqual({ kind: "done", words: 4 })
    expect(runs).toHaveLength(1)
    expect(names(runs[0])).toEqual([A, B, C])
    expect(runs[0].clips!.map((c) => c.trim.trimStartMs)).toEqual([null, 300, null])
    expect(runs[0]).not.toHaveProperty("keep")
  })

  it("stores the words once, on the version, each on its own card's clock", async () => {
    await run()
    expect(attach).toHaveBeenCalledTimes(1)
    expect(attach.mock.calls[0][0]).toMatchObject({ audioId: A, wordsOnly: true })
    expect(stored().map((w) => [w.word, w.t0, w.clip])).toEqual([
      ["one", 0.2, clipTag(url(A))], ["two", 1, clipTag(url(A))], ["three", 0.5, clipTag(url(B))], ["four", 0.1, clipTag(url(C))],
    ])
  })

  it("stores nothing when a card can't be read", async () => {
    local.ids.delete(B)
    expect((await run()).kind).toBe("failed")
    expect(runs).toHaveLength(0)
    expect(attach).not.toHaveBeenCalled()
  })

  it("hears nothing when nobody knows which card plays when", async () => {
    // An older server states no places, and the second card was saved over.
    const cell = version({ [A]: { cardTs: undefined }, [B]: { isDeleted: true }, [C]: { cardTs: undefined } })
    cell.attachments!["audio-cell1-9-new.wav"] = { ...cell.attachments![C], url: "frontier-audio://audio-cell1-9-new.wav" }
    local.ids.add("audio-cell1-9-new")
    expect((await run(cell)).kind).toBe("failed")
    expect(runs).toHaveLength(0)
  })

  it("is one line of Transcribe all, sent once, and its cost counts every card", async () => {
    const cell = version({ [C]: { trimEndMs: 1500 } })
    expect(batchAudioSeconds([cell])).toBeCloseTo(5.5)
    const report = await runTranscribeAll({ cells: [cell], projectId: "p", session: null })
    expect(report).toMatchObject({ total: 1, transcribed: 1 })
    expect(runs).toHaveLength(1)
    expect(names(runs[0])).toEqual([A, B, C])
    expect(needsTranscription({ ...cell, audioTimings: { [A]: stored() } } as CellData)).toBe(false)
  })
})

describe("the clocks", () => {
  it("puts a stretch of the joined sound back on the card it was said in", () => {
    const { pcm, place } = joinClipPcm([{ pcm: new Float32Array(20), startSec: 0 }, { pcm: new Float32Array(10).fill(1), startSec: 0.3 }], 10)
    expect(pcm.length).toBe(30)
    expect(pcm[20]).toBe(1)
    expect(place(0.5, 1)).toEqual({ clip: 0, start: 0.5, end: 1 })
    expect(place(2.2, 2.6)).toEqual({ clip: 1, start: expect.closeTo(0.5), end: expect.closeTo(0.9) })
    // Heard across the seam: the card its middle is in, and no further.
    expect(place(1.9, 2.7)).toEqual({ clip: 1, start: expect.closeTo(0.3), end: expect.closeTo(1) })
  })

  const shown = (cell: CellData, timings: WordTiming[]) =>
    takeWordTimes(cell.attachments, cell.selectedAudioId, timings)!.map((w) => [w.word, Number(w.t0.toFixed(3))])

  it("follows the player card by card, whatever was trimmed or taken away since", async () => {
    await run()
    expect(shown(version(), stored())).toEqual([["one", 0.2], ["two", 1], ["three", 2.5], ["four", 4.1]])
    // The first card's head, with "one" in it, trimmed off.
    expect(shown(version({ [A]: { trimStartMs: 800 } }), stored())).toEqual([["two", 0.2], ["three", 1.7], ["four", 3.3]])
    expect(shown(version({ [B]: { isDeleted: true } }), stored())).toEqual([["one", 0.2], ["two", 1], ["four", 2.1]])
    // One card left.
    expect(shown(version({ [B]: { isDeleted: true }, [C]: { isDeleted: true } }), stored())).toEqual([["one", 0.2], ["two", 1]])
  })

  it("leaves the words of a take in one recording as they are", () => {
    const timings = [{ word: "one", t0: 0.2, t1: 0.6, start: 0, end: 3 }]
    const cut = version({ [A]: { trimEndMs: 900 }, [B]: { url: url(A), trimStartMs: 1200 }, [C]: { isDeleted: true } })
    expect(takeWordTimes(cut.attachments, A, timings)).toBe(timings)
  })

  it("a generated voice in several recordings follows its player the same way", () => {
    // Cut in two, and its first piece saved over in the Station.
    const cell = version({ [A]: { slot: "generatedVoice", trimStartMs: 500 }, [B]: { slot: "generatedVoice" }, [C]: { isDeleted: true } })
    const voiced = { ...cell, selectedAudioId: undefined, selectedGeneratedVoiceAudioId: A, audioTimings: { [A]: [{ word: "one", t0: 0.7, t1: 0.9, start: 0, end: 3 }] } } as unknown as CellData
    expect(lineWordTimes(voiced, voiced.selectedGeneratedVoiceAudioId)!.map((w) => Number(w.t0.toFixed(3)))).toEqual([0.2])
    expect(lineWordTimes(voiced, undefined)).toBeUndefined()
  })

  it("a corrected transcript keeps each word's card", async () => {
    await run()
    expect(remapTranscriptTimings(stored(), "One two three four").map((w) => w.clip)).toEqual(stored().map((w) => w.clip))
    const more = remapTranscriptTimings(stored(), "one two three and then four")
    expect(more.map((w) => w.clip)).toEqual([0, 0, 0, 1, 1, 2].map((i) => clipTag(url([A, B, C][i]))))
    expect(more.every((w) => w.t1 > w.t0)).toBe(true)
  })
})
