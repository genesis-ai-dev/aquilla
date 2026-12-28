// Tests for the batch transcribe-all / synth-all driver.
// Verifies: filtering logic, sequential execution, progress tracking, cancel.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  runTranscribeAll,
  runSynthAll,
  getBatchProgress,
  cancelBatchTranscribe,
  cancelBatchSynth,
  needsTranscription,
  needsSynthesis,
} from "./batch-audio"
import type { CellData } from "@/hooks/useCells"
import type { ProjectRecord } from "@/lib/parsers/types"

// ---------------------------------------------------------------------------
// Mock the per-cell functions
// ---------------------------------------------------------------------------

vi.mock("./transcribe", () => ({
  transcribeCellOutcome: vi.fn(async () => ({ kind: "done" as const, words: 5 })),
}))

vi.mock("./voice-generate-helpers", () => ({
  generateCellVoice: vi.fn(async () => true),
}))

vi.mock("./transcribe-status", () => ({
  getTranscribeStatus: vi.fn(() => ({ kind: "idle" })),
  setTranscribeStatus: vi.fn(),
}))

vi.mock("./tts", () => ({
  ttsStatusKey: (id: string) => `synth:${id}`,
  getTtsStatus: vi.fn(() => ({ kind: "idle" })),
  setTtsStatus: vi.fn(),
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const makeCell = (overrides: Partial<CellData> = {}): CellData =>
  ({
    id: "c1",
    fileId: "f1",
    original: "Hello",
    translated: "Hola",
    status: "unvalidated",
    validationStatus: "none",
    activeValidators: [],
    validationHistory: [],
    history: [],
    threads: [],
    context: "",
    group: "",
    type: "text",
    ...overrides,
  }) as CellData

const mockSession = { jwt: "tok", username: "user1" } as unknown as import("@/lib/frontier/types").FrontierSession
const mockProject = { id: "proj1", sourceLanguage: "en" } as unknown as ProjectRecord

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("runTranscribeAll", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("skips cells without selectedAudioId", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const cells = [makeCell({ selectedAudioId: undefined })]
    await runTranscribeAll({ cells, projectId: "proj1", session: mockSession })
    expect(transcribeCellOutcome).not.toHaveBeenCalled()
  })

  it("skips cells that already have timings", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const cells = [
      makeCell({
        selectedAudioId: "a1",
        attachments: { a1: { url: "frontier-audio://p/f/a1.wav" } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment },
        audioTimings: { a1: [{ word: "hi", start: 0, end: 2, t0: 0, t1: 0.5 }] },
      }),
    ]
    await runTranscribeAll({ cells, projectId: "proj1", session: mockSession })
    expect(transcribeCellOutcome).not.toHaveBeenCalled()
  })

  it("calls transcribeCellOutcome once per eligible cell", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const cells = [
      makeCell({
        id: "c1",
        selectedAudioId: "a1",
        attachments: { a1: { url: "frontier-audio://p/f/a1.wav" } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment },
      }),
      makeCell({
        id: "c2",
        selectedAudioId: "a2",
        attachments: { a2: { url: "frontier-audio://p/f/a2.wav" } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment },
      }),
    ]
    await runTranscribeAll({ cells, projectId: "proj1", session: mockSession })
    expect(transcribeCellOutcome).toHaveBeenCalledTimes(2)
  })

  it("reflects done count in progress store when complete", async () => {
    const cells = [
      makeCell({
        id: "c1",
        selectedAudioId: "a1",
        attachments: { a1: { url: "frontier-audio://p/f/a1.wav" } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment },
      }),
    ]
    await runTranscribeAll({ cells, projectId: "proj1", session: mockSession })
    // Progress clears to null after completion.
    expect(getBatchProgress()).toBeNull()
  })

  it("hands every cell the lane being worked in (AQU-1978)", async () => {
    // Each take's timings ride a re-attach that deselects within the lane it
    // names; with no lane that was the `''` lane, on every line of the batch.
    const { transcribeCellOutcome } = await import("./transcribe")
    const cells = [
      makeCell({
        id: "c1",
        selectedAudioId: "a1",
        attachments: { a1: { url: "frontier-audio://p/f/a1.wav" } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment },
      }),
    ]
    await runTranscribeAll({ cells, projectId: "proj1", session: mockSession, targetLanguage: "Spanish", targetLang: "es-lane" })
    expect(transcribeCellOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ language: "Spanish", targetLang: "es-lane" }),
    )
  })
})

// AQU-928: the timeline's "transcribe these sections" row passes an explicit
// cell list, so "already transcribed" must not silently make the click a no-op
// — the per-cell Transcribe button re-runs, and so does a chosen scope.
describe("runTranscribeAll — force (an explicitly chosen scope)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const withAudio = (id: string, audioId: string, extra: Partial<CellData> = {}) =>
    makeCell({
      id,
      selectedAudioId: audioId,
      attachments: {
        [audioId]: { url: `frontier-audio://p/f/${audioId}.wav` } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment,
      },
      ...extra,
    })

  it("re-transcribes a cell that already has timings", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const cells = [
      withAudio("c1", "a1", { audioTimings: { a1: [{ word: "hi", start: 0, end: 2, t0: 0, t1: 0.5 }] } }),
    ]
    await runTranscribeAll({ cells, projectId: "proj1", session: mockSession, force: true })
    expect(transcribeCellOutcome).toHaveBeenCalledTimes(1)
  })

  it("re-transcribes a media section that already has a transcript", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const cells = [withAudio("c1", "src-a1", { medium: "media", transcription: "already here" })]
    await runTranscribeAll({ cells, projectId: "proj1", session: mockSession, force: true })
    expect(transcribeCellOutcome).toHaveBeenCalledTimes(1)
  })

  it("still skips cells with no audio to transcribe", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const cells = [makeCell({ id: "c1", selectedAudioId: undefined })]
    await runTranscribeAll({ cells, projectId: "proj1", session: mockSession, force: true })
    expect(transcribeCellOutcome).not.toHaveBeenCalled()
  })

  it("still skips a cell whose transcription is already in flight", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const { getTranscribeStatus } = await import("./transcribe-status")
    vi.mocked(getTranscribeStatus).mockReturnValue({ kind: "transcribing" } as ReturnType<typeof getTranscribeStatus>)
    await runTranscribeAll({
      cells: [withAudio("c1", "a1")], projectId: "proj1", session: mockSession, force: true,
    })
    expect(transcribeCellOutcome).not.toHaveBeenCalled()
    vi.mocked(getTranscribeStatus).mockReturnValue({ kind: "idle" } as ReturnType<typeof getTranscribeStatus>)
  })

  it("runs ONLY the cells it was given — the rest of the file is untouched", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    // The caller has already narrowed to the selection; the batch must not
    // widen it back out to every cell it could find work for.
    await runTranscribeAll({
      cells: [withAudio("c2", "a2")], projectId: "proj1", session: mockSession, force: true,
    })
    expect(transcribeCellOutcome).toHaveBeenCalledTimes(1)
    expect(vi.mocked(transcribeCellOutcome).mock.calls[0][0].cell.id).toBe("c2")
  })
})

describe("runSynthAll", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("skips cells without translated text", async () => {
    const { generateCellVoice } = await import("./voice-generate-helpers")
    const cells = [makeCell({ translated: "" })]
    await runSynthAll({ cells, project: mockProject, session: mockSession, username: "user1" })
    expect(generateCellVoice).not.toHaveBeenCalled()
  })

  it("skips cells that already have generated voice", async () => {
    const { generateCellVoice } = await import("./voice-generate-helpers")
    const cells = [makeCell({ translated: "Hola", selectedGeneratedVoiceAudioId: "g1" })]
    await runSynthAll({ cells, project: mockProject, session: mockSession, username: "user1" })
    expect(generateCellVoice).not.toHaveBeenCalled()
  })

  it("calls generateCellVoice for eligible cells", async () => {
    const { generateCellVoice } = await import("./voice-generate-helpers")
    const cells = [
      makeCell({ id: "c1", translated: "Hola" }),
      makeCell({ id: "c2", translated: "Adios" }),
    ]
    await runSynthAll({ cells, project: mockProject, session: mockSession, username: "user1" })
    expect(generateCellVoice).toHaveBeenCalledTimes(2)
  })

  // AQU-1572: each line it voices reports its own `audio generated` from the
  // attach; the run only says where they came from.
  it("tells every generation it is part of Generate all", async () => {
    const { generateCellVoice } = await import("./voice-generate-helpers")
    vi.mocked(generateCellVoice).mockClear()
    const cells = [makeCell({ id: "c1", translated: "Hola" }), makeCell({ id: "c2", translated: "Adios" })]
    await runSynthAll({ cells, project: mockProject, session: mockSession, username: "user1" })
    expect(vi.mocked(generateCellVoice).mock.calls.map(([a]) => a.surface)).toEqual(["generate-all", "generate-all"])
  })
})

describe("cancel flags", () => {
  it("cancelBatchTranscribe and cancelBatchSynth are exported no-throw functions", () => {
    expect(() => cancelBatchTranscribe()).not.toThrow()
    expect(() => cancelBatchSynth()).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// AQU-646: shared work predicates + per-cell ASR language
// ---------------------------------------------------------------------------

const att = (id: string) =>
  ({ [id]: { url: `frontier-audio://p/f/${id}.wav` } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment })

describe("needsTranscription (AQU-646)", () => {
  it("is false without a selected recording", () => {
    expect(needsTranscription(makeCell({ selectedAudioId: undefined }))).toBe(false)
  })

  it("media segment: true until the cell has transcript TEXT (timings alone don't count)", () => {
    const base = { medium: "media" as const, selectedAudioId: "a1", attachments: att("a1") }
    expect(needsTranscription(makeCell(base))).toBe(true)
    expect(needsTranscription(makeCell({ ...base, transcription: "   " }))).toBe(true)
    expect(needsTranscription(makeCell({ ...base, transcription: "bonjour" }))).toBe(false)
  })

  it("recorded take: true until the recording has word timings", () => {
    const base = { selectedAudioId: "a1", attachments: att("a1") }
    expect(needsTranscription(makeCell(base))).toBe(true)
    expect(
      needsTranscription(
        makeCell({ ...base, audioTimings: { a1: [{ word: "hi", start: 0, end: 2, t0: 0, t1: 0.5 }] } }),
      ),
    ).toBe(false)
  })
})

describe("needsSynthesis (AQU-646)", () => {
  it("requires translated text and no generated voice", () => {
    expect(needsSynthesis(makeCell({ translated: "" }))).toBe(false)
    expect(needsSynthesis(makeCell({ translated: "Hola" }))).toBe(true)
    expect(needsSynthesis(makeCell({ translated: "Hola", selectedGeneratedVoiceAudioId: "g1" }))).toBe(false)
  })
})

describe("runTranscribeAll — language follows the audio (AQU-646)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("media segments get sourceLanguage, recorded takes get targetLanguage", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const cells = [
      makeCell({ id: "m1", medium: "media", selectedAudioId: "a1", attachments: att("a1") }),
      makeCell({ id: "t1", selectedAudioId: "a2", attachments: att("a2") }),
    ]
    await runTranscribeAll({
      cells,
      projectId: "proj1",
      session: mockSession,
      sourceLanguage: "fra",
      targetLanguage: "spa",
    })
    const calls = (transcribeCellOutcome as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => c[0] as { cell: CellData; language?: string },
    )
    expect(calls.find((c) => c.cell.id === "m1")?.language).toBe("fra")
    expect(calls.find((c) => c.cell.id === "t1")?.language).toBe("spa")
  })

  it("media segments fall back to the target language when no sourceLanguage is given", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const cells = [makeCell({ id: "m1", medium: "media", selectedAudioId: "a1", attachments: att("a1") })]
    await runTranscribeAll({ cells, projectId: "proj1", session: mockSession, language: "spa" })
    const call = (transcribeCellOutcome as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as { language?: string }
    expect(call.language).toBe("spa")
  })
})

describe("needsTranscription — dub take on a media cell (SUB-29)", () => {
  it("a take-selected media cell follows the TIMINGS rule, not the transcript rule", () => {
    const takeId = "audio-c1-1700000000-abcdefgh.webm"
    const base = {
      medium: "media" as const,
      transcription: "already transcribed source",
      selectedAudioId: takeId,
      attachments: { [takeId]: { url: `frontier-audio://${takeId}` } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment },
    }
    // Transcript exists but the TAKE has no timings → still needs transcription.
    expect(needsTranscription(makeCell(base))).toBe(true)
    expect(
      needsTranscription(
        makeCell({ ...base, audioTimings: { [takeId]: [{ word: "hi", start: 0, end: 2, t0: 0, t1: 0.5 }] } }),
      ),
    ).toBe(false)
  })
})

// ── Batch progress, for whoever is reporting it (AQU-646, 2026-08-18) ────

describe("runTranscribeAll progress", () => {
  it("reports the total BEFORE any work, then counts up", async () => {
    const seen: [number, number][] = []
    await runTranscribeAll({
      cells: [
        makeCell({
          id: "c1",
          selectedAudioId: "a1",
          attachments: { a1: { url: "frontier-audio://p/f/a1.wav" } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment },
        }),
        makeCell({
          id: "c2",
          selectedAudioId: "a2",
          attachments: { a2: { url: "frontier-audio://p/f/a2.wav" } as unknown as import("@/lib/codex-editor/types").CodexCellAttachment },
        }),
      ],
      projectId: "p1",
      session: null,
      onProgress: (done, total) => seen.push([done, total]),
    })
    // The zeroth call is the point: on a cold run the Whisper model download
    // happens inside the first cell, so without it the screen would sit empty
    // for most of the wait.
    expect(seen[0]).toEqual([0, 2])
    expect(seen[seen.length - 1]).toEqual([2, 2])
  })

  it("stays silent when nothing needs transcribing", async () => {
    const onProgress = vi.fn()
    await runTranscribeAll({ cells: [], projectId: "p1", session: null, onProgress })
    expect(onProgress).not.toHaveBeenCalled()
  })
})

// AQU-1681: a recording split into many rows is transcribed a minute at a time
// on the hosted service (60 requests per 15 minutes per person), and a batch
// that reaches the limit waits rather than failing rows.
describe("runTranscribeAll — a minute at a time (AQU-1681)", () => {
  const CLIP = "audio-f1-1792105301290-7brtt9hly"
  const shared = (id: string, startMs: number, endMs: number, over: Partial<CellData> = {}) => makeCell({
    id, medium: "media", selectedAudioId: CLIP,
    attachments: { [CLIP]: { url: `frontier-audio://${CLIP}.m4a`, trimStartMs: startMs, trimEndMs: endMs } } as unknown as CellData["attachments"],
    ...over,
  })
  const rows = () => [shared("r1", 0, 3000), shared("r2", 4000, 7000), shared("r3", 8000, 11000)]

  beforeEach(async () => {
    vi.clearAllMocks()
    const chunked = await import("./transcribe-chunked")
    vi.spyOn(chunked, "transcribeChunk").mockResolvedValue(new Map())
  })

  it("sends a hosted batch's rows as one minute, counting every row toward progress", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const { transcribeChunk } = await import("./transcribe-chunked")
    const seen: [number, number][] = []
    await runTranscribeAll({ cells: rows(), projectId: "p1", session: mockSession, onProgress: (d, t) => seen.push([d, t]) })
    expect(vi.mocked(transcribeChunk)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(transcribeChunk).mock.calls[0]![0].rows.map((r) => r.cell.id)).toEqual(["r1", "r2", "r3"])
    expect(transcribeCellOutcome).not.toHaveBeenCalled()
    expect(seen).toEqual([[0, 3], [3, 3]])
  })

  it("leaves rows that already have their text alone, and out of the audio sent", async () => {
    const { transcribeChunk } = await import("./transcribe-chunked")
    const cells = [shared("r1", 0, 3000), shared("r2", 4000, 7000, { transcription: "done" }), shared("r3", 8000, 11000), shared("r4", 12000, 15000)]
    await runTranscribeAll({ cells, projectId: "p1", session: mockSession })
    expect(vi.mocked(transcribeChunk).mock.calls.flatMap(([c]) => c.rows.map((r) => r.cell.id))).toEqual(["r1", "r3", "r4"])
  })

  it("packs only as much as the account's model takes in one request", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const { transcribeChunk } = await import("./transcribe-chunked")
    const { setTranscriptionModel } = await import("./transcription-model")
    const twelve = () => [shared("r1", 0, 12_000), shared("r2", 13_000, 25_000), shared("r3", 26_000, 38_000)]
    setTranscriptionModel(mockSession.username, "omni-ctc")
    try {
      await runTranscribeAll({ cells: twelve(), projectId: "p1", session: mockSession })
    } finally {
      setTranscriptionModel(mockSession.username, "auto")
    }
    // 12 + 0.5 + 12 s fits Omnilingual's 30 s; the third row would not.
    expect(vi.mocked(transcribeChunk).mock.calls.map(([c]) => c.rows.map((r) => r.cell.id))).toEqual([["r1", "r2"]])
    expect(vi.mocked(transcribeCellOutcome).mock.calls.map(([a]) => a.cell.id)).toEqual(["r3"])
  })

  it("stays row by row for a chosen selection and for on-device Whisper", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const { transcribeChunk } = await import("./transcribe-chunked")
    await runTranscribeAll({ cells: rows(), projectId: "p1", session: mockSession, force: true })
    await runTranscribeAll({ cells: rows(), projectId: "p1", session: null })
    expect(transcribeChunk).not.toHaveBeenCalled()
    expect(transcribeCellOutcome).toHaveBeenCalledTimes(6)
  })

  it("waits out the hosted limit, showing when it carries on, and stops waiting on Cancel", async () => {
    vi.useFakeTimers()
    const { transcribeChunk } = await import("./transcribe-chunked")
    let waited: Promise<void> | null = null
    vi.mocked(transcribeChunk).mockImplementation(async (_chunk, ctx) => {
      waited = ctx.onRateLimited!(420)
      await waited.catch(() => {})
      return new Map()
    })
    const onWaiting = vi.fn()
    const run = runTranscribeAll({ cells: rows(), projectId: "p1", session: mockSession, onWaiting })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getBatchProgress()?.waitingUntil).toBeGreaterThan(Date.now() + 400_000)
    expect(onWaiting).toHaveBeenCalledWith(getBatchProgress()?.waitingUntil)
    cancelBatchTranscribe()
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(waited!).rejects.toThrow(/cancelled/)
    expect(onWaiting).toHaveBeenLastCalledWith(null)
    await run
    expect(getBatchProgress()).toBeNull()
    vi.useRealTimers()
  })

  it("keeps the decoded recording for the whole run, a long wait included", async () => {
    vi.useFakeTimers()
    const { primeSharedClipPcm, hasSharedClipPcm, SHARED_CLIP_IDLE_MS } = await import("./shared-clip-pcm")
    const { transcribeChunk } = await import("./transcribe-chunked")
    primeSharedClipPcm(`${CLIP}.m4a`, new Float32Array(16))
    vi.mocked(transcribeChunk).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20 * 60_000))
      return new Map()
    })
    const run = runTranscribeAll({ cells: rows(), projectId: "p1", session: mockSession })
    await vi.advanceTimersByTimeAsync(19 * 60_000)
    expect(hasSharedClipPcm(`${CLIP}.m4a`)).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    await run
    await vi.advanceTimersByTimeAsync(SHARED_CLIP_IDLE_MS)
    expect(hasSharedClipPcm(`${CLIP}.m4a`)).toBe(false)
    vi.useRealTimers()
  })
})

// ── AQU-2375: a run counts its rows, and is kept so a reload doesn't end it ──

describe("runTranscribeAll reports each row (AQU-2375)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  const take = (id: string) => makeCell({
    id,
    selectedAudioId: `${id}-take`,
    attachments: { [`${id}-take`]: { type: "audio", url: `frontier-audio://${id}-take.webm` } } as unknown as CellData["attachments"],
  })

  it("counts what landed and what failed, instead of one flat success", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    vi.mocked(transcribeCellOutcome).mockImplementation(async ({ cell }) =>
      cell.id === "c2" ? { kind: "failed", message: "HTTP 500" } : { kind: "done", words: 3 })
    const report = await runTranscribeAll({ cells: [take("c1"), take("c2"), take("c3")], projectId: "p1", session: null })
    expect(report).toMatchObject({ total: 3, transcribed: 2, notRun: 0, cancelled: false, started: true })
    expect(report.failed.map((f) => [f.cellId, f.message, f.cell?.id])).toEqual([["c2", "HTTP 500", "c2"]])
  })

  it("says nothing ran when there was nothing to transcribe", async () => {
    const report = await runTranscribeAll({ cells: [makeCell()], projectId: "p1", session: null })
    expect(report.started).toBe(false)
  })

  it("keeps the run while it goes and forgets it when it ends", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const { __storedTranscribeRuns } = await import("./transcribe-runs")
    let seenWhileRunning = 0
    vi.mocked(transcribeCellOutcome).mockImplementation(async () => {
      seenWhileRunning = __storedTranscribeRuns().length
      return { kind: "done", words: 1 }
    })
    await runTranscribeAll({
      cells: [take("c1")], projectId: "p1", session: null,
      keep: { fileId: "f1", fileName: "Session 4.mp3", kind: "all" },
    })
    expect(seenWhileRunning).toBe(1)
    expect(__storedTranscribeRuns()).toEqual([])
  })

  // AQU-2375 (review, Nov 9)
  it("keeps who started the run and the language it was started in", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const { __storedTranscribeRuns } = await import("./transcribe-runs")
    let kept: { username?: string; lane?: string } | undefined
    vi.mocked(transcribeCellOutcome).mockImplementation(async () => {
      kept = __storedTranscribeRuns()[0]
      return { kind: "done", words: 1 }
    })
    await runTranscribeAll({
      cells: [take("c1")], projectId: "p1", session: { username: "amina", jwt: "j" } as never, targetLang: "fr",
      keep: { fileId: "f1", fileName: "Session 4.mp3", kind: "all" },
    })
    expect(kept).toMatchObject({ username: "amina", lane: "fr" })
  })

  // AQU-2534 on dev: an account is known by its key in this browser, not its
  // sign-in name, which a new account can take once the old one is deleted.
  it("keeps the run under the account's key, not its sign-in name", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const { __storedTranscribeRuns } = await import("./transcribe-runs")
    let kept: { username?: string } | undefined
    vi.mocked(transcribeCellOutcome).mockImplementation(async () => {
      kept = __storedTranscribeRuns()[0]
      return { kind: "done", words: 1 }
    })
    await runTranscribeAll({
      cells: [take("c1")], projectId: "p1",
      session: { username: "amina", jwt: "j", accountId: "7", storageKey: "account:7:abc" } as never,
      keep: { fileId: "f1", fileName: "Session 4.mp3", kind: "all" },
    })
    expect(kept).toMatchObject({ username: "account:7:abc" })
  })

  it("carries a stopped run on: counts what landed before, and reports the whole run", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    vi.mocked(transcribeCellOutcome).mockResolvedValue({ kind: "done", words: 2 })
    const handle = { id: "run-1", row: vi.fn(), end: vi.fn(), park: vi.fn() }
    const stored = {
      id: "run-1", projectId: "p1", fileId: "f1", fileName: "a.mp3", kind: "all" as const,
      cellIds: ["c1", "c2", "c3", "c4"], doneIds: ["c1"], failed: [{ cellId: "c2", message: "HTTP 500" }],
      force: false, startedAt: 0, beatAt: 0, tab: "old",
    }
    const progress: [number, number][] = []
    const report = await runTranscribeAll({
      cells: [take("c3"), take("c4")], projectId: "p1", session: null,
      carryOn: { stored, handle, failedCells: [take("c2")] },
      onProgress: (d, t) => progress.push([d, t]),
    })
    expect(progress[0]).toEqual([1, 4])
    expect(progress.at(-1)).toEqual([3, 4])
    expect(report).toMatchObject({ total: 4, transcribed: 3 })
    expect(report.failed.map((f) => [f.cellId, f.cell?.id])).toEqual([["c2", "c2"]])
    expect(handle.row).toHaveBeenCalledTimes(2)
    expect(handle.end).toHaveBeenCalledTimes(1)
  })

  // AQU-2375 (review, Nov 9): a reload cuts the request in flight off, and
  // script lives long enough to see it fail. That is the page going, not the
  // rows failing: the run stays kept, with no failures written, for the next
  // page to carry on.
  it("a reload mid-run leaves the run kept, with nothing marked failed", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    const { __storedTranscribeRuns, __setPageLeavingForTests, dropStoredTranscribeRun } = await import("./transcribe-runs")
    const sent: string[] = []
    vi.mocked(transcribeCellOutcome).mockImplementation(async ({ cell }) => {
      sent.push(cell.id)
      if (cell.id === "c1") return { kind: "done", words: 3 }
      __setPageLeavingForTests(true)
      return { kind: "failed", message: "Failed to fetch" }
    })
    try {
      const report = await runTranscribeAll({
        cells: [take("c1"), take("c2"), take("c3")], projectId: "p1", session: null,
        keep: { fileId: "f1", fileName: "Session 4.mp3", kind: "all" },
      })
      expect(report.interrupted).toBe(true)
      expect(report.failed).toEqual([])
      // The row after the one cut off is never sent.
      expect(sent).toEqual(["c1", "c2"])
      const kept = __storedTranscribeRuns()
      expect(kept.map((r) => r.cellIds)).toEqual([["c1", "c2", "c3"]])
      expect(kept[0]!.failed).toEqual([])
    } finally {
      __setPageLeavingForTests(false)
      for (const run of __storedTranscribeRuns()) dropStoredTranscribeRun(run.id)
    }
  })

  it("a row stopped by Cancel is not counted as failed", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    vi.mocked(transcribeCellOutcome).mockImplementation(async () => {
      cancelBatchTranscribe()
      return { kind: "failed", message: "transcription cancelled" }
    })
    const report = await runTranscribeAll({ cells: [take("c1")], projectId: "p1", session: null })
    expect(report.failed).toEqual([])
    expect(report.cancelled).toBe(true)
  })
})

// AQU-2836: offline means pause, not fail. A hotspot that drops at row 7 of 55
// used to fail the other 48 rows within seconds.
describe("runTranscribeAll waits out a lost connection (AQU-2836)", () => {
  const take = (id: string) => makeCell({
    id,
    selectedAudioId: `${id}-take`,
    attachments: { [`${id}-take`]: { type: "audio", url: `frontier-audio://${id}-take.webm` } } as unknown as CellData["attachments"],
  })
  let online = true

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    online = true
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("pauses a row the connection failed, says so in the banner, and goes on when back online", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    let calls = 0
    vi.mocked(transcribeCellOutcome).mockImplementation(async () => {
      calls += 1
      if (calls === 1) {
        online = false
        return { kind: "failed", message: "Load failed" }
      }
      return { kind: "done", words: 2 }
    })
    const run = runTranscribeAll({ cells: [take("c1")], projectId: "p1", session: null })
    await vi.waitFor(() => expect(getBatchProgress()?.waitingForConnection).toBe(true))
    expect(calls).toBe(1)

    online = true
    window.dispatchEvent(new Event("online"))
    const report = await run
    expect(report).toMatchObject({ total: 1, transcribed: 1, failed: [], cancelled: false })
    expect(calls).toBe(2)
    expect(getBatchProgress()).toBeNull()
  })

  it("Cancel ends the wait at once, and the row is not counted as failed", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    vi.mocked(transcribeCellOutcome).mockImplementation(async () => {
      online = false
      return { kind: "failed", message: "Failed to fetch" }
    })
    const run = runTranscribeAll({ cells: [take("c1")], projectId: "p1", session: null })
    await vi.waitFor(() => expect(getBatchProgress()?.waitingForConnection).toBe(true))
    cancelBatchTranscribe()
    const report = await run
    expect(report).toMatchObject({ cancelled: true, failed: [], transcribed: 0 })
    expect(transcribeCellOutcome).toHaveBeenCalledTimes(1)
  })

  it("a refusal from the server still fails the row at once", async () => {
    const { transcribeCellOutcome } = await import("./transcribe")
    vi.mocked(transcribeCellOutcome).mockImplementation(async () => ({ kind: "failed", message: "Hosted transcription failed (400). Try again." }))
    const report = await runTranscribeAll({ cells: [take("c1")], projectId: "p1", session: null })
    expect(report.failed.map((f) => f.cellId)).toEqual(["c1"])
    expect(transcribeCellOutcome).toHaveBeenCalledTimes(1)
  })
})
