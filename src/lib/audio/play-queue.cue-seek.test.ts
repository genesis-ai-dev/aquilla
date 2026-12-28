// AQU-2784: opening the Media view restores the last line, which cues the
// recording PAUSED (startQueueAtTime play:false) and then seeks again while
// that cue is still loading. The second seek must keep the cue paused: a
// "loading" queue is only playing if its open was asked to play.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CellData } from "@/hooks/useCells"

const streamUrl = vi.fn()
vi.mock("./upload", async () => {
  const actual = await vi.importActual<typeof import("./upload")>("./upload")
  return {
    ...actual,
    getCellAudioStreamUrl: (...args: unknown[]) => streamUrl(...args),
  }
})
vi.mock("./bytes-cache", () => ({
  audioCacheGet: async () => null,
  audioCachePut: async () => undefined,
}))
vi.mock("./sync-token-fetcher", () => ({
  audioSyncTokenFetcherForSession: () => async () => "tok",
}))

import {
  getQueueState,
  seekQueueToTime,
  setQueueTimingMode,
  startQueueAtTime,
  stopQueue,
  type PlayContext,
} from "./play-queue"
import { buildFrontierAudioUrl } from "./upload"

class FakeAudio {
  static instances: FakeAudio[] = []
  src: string
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  currentTime = 0
  duration = 60
  readyState = 4
  preload = ""
  onended: null | (() => void) = null
  onerror: null | (() => void) = null
  ontimeupdate: null | (() => void) = null
  onloadedmetadata: null | (() => void) = null
  ondurationchange: null | (() => void) = null
  onpause: null | (() => void) = null
  onplay: null | (() => void) = null
  constructor(src = "") {
    this.src = src
    FakeAudio.instances.push(this)
  }
  play(): Promise<void> {
    this.paused = false
    this.onplay?.()
    return Promise.resolve()
  }
  pause(): void {
    this.paused = true
    this.onpause?.()
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

const CLIP = buildFrontierAudioUrl("audio-f1-1690000000-recording", "mp3")
const line = (id: string, startTime: number, endTime: number): CellData =>
  ({
    id, fileId: "f1", original: "", translated: "", medium: "media", startTime, endTime,
    selectedAudioId: "audio-f1-1690000000-recording.mp3",
    attachments: { "audio-f1-1690000000-recording.mp3": { type: "audio", url: CLIP } },
  }) as unknown as CellData

const ctx = (cells: CellData[]): PlayContext => ({
  cells,
  projectId: "p1",
  session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
}

describe("a seek while a paused cue is still loading (AQU-2784)", () => {
  beforeEach(() => {
    FakeAudio.instances = []
    vi.stubGlobal("Audio", FakeAudio)
    streamUrl.mockReset()
    setQueueTimingMode("dubbing")
  })
  afterEach(() => {
    stopQueue()
    vi.unstubAllGlobals()
  })

  it("lands paused, and nothing plays", async () => {
    let release!: (url: string) => void
    streamUrl.mockReturnValue(new Promise<string>((r) => { release = r }))
    const cells = [line("l1", 0, 10), line("l2", 10, 20)]

    startQueueAtTime(ctx(cells), 12, { play: false })
    expect(getQueueState().kind).toBe("loading")
    // The restore's second seek, while the first cue is still opening.
    seekQueueToTime(12)

    release("http://audio.test/stream.mp3")
    await settle()

    expect(getQueueState()).toMatchObject({ kind: "paused", cellId: "l2" })
    expect(FakeAudio.instances.every((a) => a.paused)).toBe(true)
  })

  it("a load that was asked to play still plays after the seek", async () => {
    let release!: (url: string) => void
    streamUrl.mockReturnValue(new Promise<string>((r) => { release = r }))
    const cells = [line("l1", 0, 10), line("l2", 10, 20)]

    startQueueAtTime(ctx(cells), 12, { play: true })
    seekQueueToTime(15)

    release("http://audio.test/stream.mp3")
    await settle()

    expect(getQueueState()).toMatchObject({ kind: "playing", cellId: "l2" })
  })
})
