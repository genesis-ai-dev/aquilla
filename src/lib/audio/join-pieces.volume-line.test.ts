// AQU-2668 (Sam, Nov 19): "Join into one recording" stitches the pieces'
// volume lines, with a 10 ms ramp at each seam where the levels differ, so
// there's no click. This replaces question 49's "the first piece's volume wins".
import { beforeEach, describe, expect, it, vi } from "vitest"

const attaches: Array<Record<string, unknown>> = []
const gains: Array<Record<string, unknown>> = []

vi.mock("@/lib/audio/upload", async (orig) => {
  const real = await orig<typeof import("@/lib/audio/upload")>()
  return {
    ...real,
    fetchCellAudio: vi.fn(async () => new Uint8Array(3000)),
    uploadCellAudio: vi.fn(async (args: { audioId: string; ext: string; blob: Blob }) => ({ audioId: args.audioId, ext: args.ext, url: real.buildFrontierAudioUrl(args.audioId, args.ext), sizeBytes: args.blob.size })),
  }
})
// AQU-2835: the pieces are read through the one take reader, which stores what
// it fetched; the whole cache module is stubbed, as the other join tests do.
vi.mock("@/lib/audio/bytes-cache", async () => ({
  ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub,
  audioCacheGet: vi.fn(async () => null), audioCachePut: vi.fn(async () => {}) }))
vi.mock("@/lib/sync/events-emit", () => ({
  emitCellAudioAttach: vi.fn(async (input: Record<string, unknown>) => { attaches.push(input); return "ev" }),
  emitCellAudioPlace: vi.fn(async () => "ev-place"),
  emitCellAudioGain: vi.fn(async (input: Record<string, unknown>) => { gains.push(input); return "ev-gain" }),
}))
vi.mock("@/lib/audio/audio-attachments-bus", () => ({ injectOptimisticAudioAttachment: vi.fn(), notifyAudioAttachmentsChanged: vi.fn() }))
vi.mock("@/lib/audio/sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "token" }))
vi.mock("@/lib/audio/decode-mono", () => ({
  TARGET_RATE: 1000,
  decodeToMono48k: vi.fn(async (bytes: Uint8Array) => new Float32Array(bytes.length)),
  concatPcm: (clips: Float32Array[]) => {
    const out = new Float32Array(clips.reduce((n, c) => n + c.length, 0))
    let at = 0
    for (const c of clips) { out.set(c, at); at += c.length }
    return out
  },
}))
vi.mock("@/lib/audio/wav-encode", () => ({ encodeWavPcm16: (samples: Float32Array) => new Blob([new Uint8Array(samples.length)]) }))

import { joinedLevelOf, joinTakePieces } from "./join-pieces"
import { lineDbAt, splitLineAt, SEAM_RAMP_MS } from "./volume-line"
import type { CellData } from "@/hooks/useCells"

const session = { jwt: "jwt", username: "dev", createdAt: "" } as never
const URL_A = "frontier-audio://audio-c1-1700000000000-a.wav"
const LINE_C1 = { id: "c1", fileId: "f1", startTime: 10, endTime: 20 } as unknown as CellData
const args = { session, projectId: "p1", fileId: "f1", cellId: "c1", slot: "recording", username: "dev", line: LINE_C1, onLayer: false }

beforeEach(() => {
  attaches.length = 0
  gains.length = 0
})

describe("the joined take's level", () => {
  it("a cut's two pieces, unchanged, join back into the line the cut split", () => {
    const line = [{ atMs: 0, db: 0 }, { atMs: 1000, db: -6 }, { atMs: 3000, db: 0 }]
    const { first, second } = splitLineAt(line, 2000)
    const lvl = joinedLevelOf([
      { gainPoints: first, gainDb: -2.5, fromMs: 0, toMs: 2000, atMs: 0 },
      { gainPoints: second, gainDb: null, fromMs: 2000, toMs: 3000, atMs: 2000 },
    ])
    for (const ms of [0, 500, 1000, 1999, 2000, 2001, 2500, 3000]) expect(lineDbAt(lvl.gainPoints, ms)).toBeCloseTo(lineDbAt(line, ms), 6)
  })

  it("pieces at different flat volumes ramp over 10 ms at the seam (not the first piece's volume)", () => {
    const lvl = joinedLevelOf([
      { gainDb: -6, fromMs: 0, toMs: 1000, atMs: 0 },
      { gainDb: null, fromMs: 1000, toMs: 2000, atMs: 1000 },
    ])
    expect(lvl.gainPoints).toEqual([{ atMs: 1000 - SEAM_RAMP_MS / 2, db: -6 }, { atMs: 1000 + SEAM_RAMP_MS / 2, db: 0 }])
    // Older copies play the average gain, held in −12…+6.
    expect(lvl.gainDb).toBe(-2.5)
  })

  it("pieces at one flat volume join at that volume, with no line", () => {
    expect(joinedLevelOf([
      { gainDb: -4, fromMs: 0, toMs: 1000, atMs: 0 },
      { gainDb: -4, fromMs: 1000, toMs: 2000, atMs: 1000 },
    ])).toEqual({ gainDb: -4, fadeInMs: null, fadeOutMs: null, gainPoints: null })
  })

  it("keeps the fades at the joined take's ends: the first piece's fade in, the last fade out", () => {
    const lvl = joinedLevelOf([
      { gainDb: null, fadeInMs: 100, fadeOutMs: 300, fromMs: 0, toMs: 1000, atMs: 0 },
      { gainDb: null, fadeOutMs: 200, fromMs: 1000, toMs: 2000, atMs: 1000 },
    ])
    expect(lvl).toMatchObject({ fadeInMs: 100, fadeOutMs: 200 })
    expect(joinedLevelOf([{ gainDb: null, fromMs: 0, toMs: 1, atMs: 0 }])).toEqual({ gainDb: null, fadeInMs: null, fadeOutMs: null, gainPoints: null })
  })
})

describe("joinTakePieces writes the stitched level", () => {
  it("over the whole recording, on the recording's clock", async () => {
    await joinTakePieces({ ...args, pieces: [
      { audioId: "a.wav", url: URL_A, trimStartMs: null, trimEndMs: 1000, durationMs: 3000, gainDb: -6 },
      { audioId: "b.wav", url: URL_A, trimStartMs: 1000, trimEndMs: null, durationMs: 3000 },
    ] })
    expect(gains).toEqual([expect.objectContaining({ audioId: attaches[0].audioId, gainPoints: [{ atMs: 995, db: -6 }, { atMs: 1005, db: 0 }] })])
  })

  it("decoded and joined: each piece's line lands where its sound does in the joined recording", async () => {
    await joinTakePieces({ ...args, pieces: [
      { audioId: "a.wav", url: URL_A, trimStartMs: 200, trimEndMs: 1000, gainDb: -6 },
      { audioId: "b.wav", url: URL_A, trimStartMs: 1500, trimEndMs: 2500, gainPoints: [{ atMs: 1500, db: 0 }, { atMs: 2500, db: -12 }] },
    ] })
    const pts = gains[0].gainPoints as { atMs: number; db: number }[]
    // The first piece's 800 ms, then the second's ramp from 0 to -12 over 1 s.
    expect(lineDbAt(pts, 400)).toBe(-6)
    const second = [{ atMs: 1500, db: 0 }, { atMs: 2500, db: -12 }]
    expect(lineDbAt(pts, 800)).toBeCloseTo(-3, 1)
    expect(lineDbAt(pts, 1300)).toBeCloseTo(lineDbAt(second, 2000), 1)
    expect(lineDbAt(pts, 1800)).toBe(-12)
  })

  it("pieces that play flat and as recorded write no level at all", async () => {
    await joinTakePieces({ ...args, pieces: [
      { audioId: "a.wav", url: URL_A, trimStartMs: null, trimEndMs: 1000, durationMs: 3000 },
      { audioId: "b.wav", url: URL_A, trimStartMs: 1000, trimEndMs: null, durationMs: 3000 },
    ] })
    expect(gains).toEqual([])
  })
})
