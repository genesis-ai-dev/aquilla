// AQU-2523: Transcribe all does not send again a recording whose transcript
// this device made and has not delivered yet (a slow connection, an offline
// queue, a reload in between), and does send it again once that save failed.
// Against the real outbox (fake IndexedDB), so the read the run makes is the
// one tested.

import { describe, it, expect, vi, beforeEach } from "vitest"
import "fake-indexeddb/auto"
import {
  enqueueOutboxEvent,
  quarantineOutboxEvents,
  resetOutboxConnectionForTests,
} from "@/lib/sync/outbox"
import { CQRS_SCHEMA_VERSION, type CqrsRawEvent } from "@/lib/sync/outbox-types"
import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import { needsTranscription, runTranscribeAll } from "./batch-audio"
import { queuedTranscriptKey, queuedTranscriptsFrom, readQueuedTranscripts } from "./queued-transcripts"
import { transcribeCellOutcome } from "./transcribe"

vi.mock("./transcribe", () => ({
  transcribeCellOutcome: vi.fn(async () => ({ kind: "done" as const, words: 5 })),
}))
vi.mock("./voice-generate-helpers", () => ({ generateCellVoice: vi.fn(async () => true) }))
vi.mock("./transcribe-status", () => ({
  getTranscribeStatus: vi.fn(() => ({ kind: "idle" })),
  setTranscribeStatus: vi.fn(),
}))
vi.mock("./tts", () => ({
  ttsStatusKey: (id: string) => `synth:${id}`,
  getTtsStatus: vi.fn(() => ({ kind: "idle" })),
  setTtsStatus: vi.fn(),
}))

const PROJECT = "p1"
const FILE = "f1"
const session = { jwt: "tok", username: "user1" } as unknown as import("@/lib/frontier/types").FrontierSession
const WORDS = [{ word: "hola", t0: 0, t1: 0.5, start: 0, end: 4 }]

function cell(id: string, audioId: string, over: Partial<CellData> = {}): CellData {
  return {
    id, fileId: FILE, original: "Hello", translated: "Hola", status: "unvalidated",
    validationStatus: "none", activeValidators: [], validationHistory: [], history: [],
    threads: [], context: "", group: "", type: "text",
    selectedAudioId: audioId,
    attachments: { [audioId]: { url: `frontier-audio://${audioId}`, type: "audio" } as CodexCellAttachment },
    ...over,
  } as CellData
}

let seq = 0
/** The words-only re-attach a transcription (or a correction, or a Clear) queues. */
function wordsEvent(cellId: string, audioId: string, payload: Record<string, unknown>, over: Record<string, unknown> = {}) {
  seq += 1
  return {
    id: `evt-${seq}`, schemaVersion: CQRS_SCHEMA_VERSION, kind: "cell.audio.attach",
    projectId: PROJECT, fileId: FILE, cellId, parentId: null, author: "user1",
    payload: { audioId, url: `frontier-audio://${audioId}`, slot: "recording", wordsOnly: true, ...payload },
    clientTs: seq, ...over,
  } as unknown as CqrsRawEvent<"cell.audio.attach">
}

async function sentCellIds(cells: CellData[], force = false): Promise<string[]> {
  vi.mocked(transcribeCellOutcome).mockClear()
  await runTranscribeAll({ cells, projectId: PROJECT, session, ...(force ? { force } : {}) })
  return vi.mocked(transcribeCellOutcome).mock.calls.map((c) => (c[0] as { cell: CellData }).cell.id)
}

describe("AQU-2523 — Transcribe all and this device's queued transcripts", () => {
  beforeEach(async () => {
    await resetOutboxConnectionForTests()
    await new Promise<void>((resolve, reject) => {
      const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
      d.onblocked = () => resolve()
      d.onsuccess = () => resolve()
      d.onerror = () => reject(d.error)
    })
  })

  it("does not send a take again whose words are still queued (an offline queue, after a reload)", async () => {
    await enqueueOutboxEvent(wordsEvent("c1", "take-c1", { timings: WORDS }))
    // The read has no words for either take yet.
    expect(await sentCellIds([cell("c1", "take-c1"), cell("c2", "take-c2")])).toEqual(["c2"])
  })

  it("does not send a media section again whose transcript is still queued", async () => {
    await enqueueOutboxEvent(wordsEvent("m1", "src-1", { timings: WORDS, transcription: "hola" }))
    expect(await sentCellIds([cell("m1", "src-1", { medium: "media" })])).toEqual([])
  })

  it("sends it again once that save was refused (a 4xx), so nothing is lost", async () => {
    const event = wordsEvent("c1", "take-c1", { timings: WORDS })
    await enqueueOutboxEvent(event)
    await quarantineOutboxEvents([event.id], { status: 403, reason: "HTTP 403" })
    expect(await sentCellIds([cell("c1", "take-c1")])).toEqual(["c1"])
  })

  it("still counts a save that failed on the network or a 5xx: it is sent again on reconnect", async () => {
    const dropped = wordsEvent("c1", "take-c1", { timings: WORDS })
    const serverDown = wordsEvent("c2", "take-c2", { timings: WORDS })
    await enqueueOutboxEvent(dropped)
    await enqueueOutboxEvent(serverDown)
    await quarantineOutboxEvents([dropped.id], { status: 0, reason: "malformed response" })
    await quarantineOutboxEvents([serverDown.id], { status: 503, reason: "HTTP 503" })
    expect(await sentCellIds([cell("c1", "take-c1"), cell("c2", "take-c2")])).toEqual([])
  })

  it("goes by the newest queued write: a Clear after the transcription leaves it to do", async () => {
    await enqueueOutboxEvent(wordsEvent("c1", "take-c1", { timings: WORDS }))
    await enqueueOutboxEvent(wordsEvent("c1", "take-c1", { timings: [], asr: { text: "", model: "m" } }))
    await enqueueOutboxEvent(wordsEvent("m1", "src-1", { timings: WORDS, transcription: "hola" }))
    await enqueueOutboxEvent(wordsEvent("m1", "src-1", { timings: [], transcription: "" }))
    expect(await sentCellIds([cell("c1", "take-c1"), cell("m1", "src-1", { medium: "media" })])).toEqual(["c1", "m1"])
  })

  it("only the words of THIS recording count: another take on the line, or an attach with no words, does not", async () => {
    await enqueueOutboxEvent(wordsEvent("c1", "older-take", { timings: WORDS }))
    await enqueueOutboxEvent(wordsEvent("c2", "take-c2", {}, { payload: { audioId: "take-c2", url: "frontier-audio://take-c2", slot: "recording" } }))
    expect(await sentCellIds([cell("c1", "take-c1"), cell("c2", "take-c2")])).toEqual(["c1", "c2"])
  })

  it("a chosen selection (force) re-transcribes on purpose, queued or not", async () => {
    await enqueueOutboxEvent(wordsEvent("c1", "take-c1", { timings: WORDS }))
    expect(await sentCellIds([cell("c1", "take-c1")], true)).toEqual(["c1"])
  })

  it("the menu count uses the same set", async () => {
    await enqueueOutboxEvent(wordsEvent("c1", "take-c1", { timings: WORDS }))
    const queued = await readQueuedTranscripts(PROJECT, [FILE])
    expect(queued.has(queuedTranscriptKey("c1", "take-c1"))).toBe(true)
    expect(needsTranscription(cell("c1", "take-c1"), queued)).toBe(false)
    expect(needsTranscription(cell("c1", "take-c1"))).toBe(true)
  })

  it("keeps to the files asked about", () => {
    const records = [
      { id: "a", enqueuedAt: 1, attempts: 0, lastAttemptAt: null, lastError: null, status: "pending" as const, event: wordsEvent("c1", "take-c1", { timings: WORDS }) },
      { id: "b", enqueuedAt: 2, attempts: 0, lastAttemptAt: null, lastError: null, status: "pending" as const, event: wordsEvent("c9", "take-c9", { timings: WORDS }, { fileId: "other" }) },
    ]
    expect([...queuedTranscriptsFrom(records, new Set([FILE]))]).toEqual([queuedTranscriptKey("c1", "take-c1")])
  })
})
