// Question 152: following the recordings, Play selected's jump between two
// chosen lines that are not neighbours used to wait for the next 60 ms
// boundary beat, so up to a beat of the line in between — the next line's
// part of the one recording — was heard first (45–52 ms in Safari's engine).
// Near a part's end a timer is now aimed at it, as the source-following
// transport does (play-queue.play-selected.test.ts), so the jump lands there.
//
// The fake element here keeps its own clock while playing (from the faked
// Date), as a real one does, so nothing but the queue's own timers moves the
// run on — no timeupdate is ever fired.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getQueueState, setQueueTimingMode, startQueue, stopQueue, type PlayContext } from "./play-queue"
import type { CellData } from "@/hooks/useCells"

const CLIP = "http://audio.test/imported.mp3"
const SOURCE_ID = "audio-f1-1690000000-shared.mp3"

class RollingAudio {
  static instances: RollingAudio[] = []
  /** Every place the recording was heard from → to, in clip seconds. */
  heard: { from: number; to: number }[] = []
  private base = 0
  private since = 0
  get currentTime(): number {
    return this.paused ? this.base : this.base + ((Date.now() - this.since) / 1000) * this.playbackRate
  }
  set currentTime(v: number) {
    this.closeStretch()
    this.base = v
    this.since = Date.now()
    if (!this.paused) this.heard.push({ from: v, to: v })
  }
  duration = 600
  paused = true
  ended = false
  muted = false
  volume = 1
  playbackRate = 1
  readyState = 4
  preload = ""
  error = null
  src: string
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  ontimeupdate: (() => void) | null = null
  onloadedmetadata: (() => void) | null = null
  oncanplay: (() => void) | null = null
  onplay: (() => void) | null = null
  onpause: (() => void) | null = null
  constructor(src: string) {
    this.src = src
    RollingAudio.instances.push(this)
    queueMicrotask(() => this.onloadedmetadata?.())
  }
  private closeStretch(): void {
    const last = this.heard[this.heard.length - 1]
    if (last && !this.paused) last.to = this.currentTime
  }
  async play(): Promise<void> {
    if (!this.paused) return
    this.base = this.currentTime
    this.since = Date.now()
    this.paused = false
    this.heard.push({ from: this.base, to: this.base })
    this.onplay?.()
  }
  pause(): void {
    if (this.paused) return
    this.closeStretch()
    this.base = this.currentTime
    this.paused = true
    this.onpause?.()
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(): void {}
}

function section(id: string, start: number, end: number): CellData {
  return {
    id, fileId: "f1", original: "x".repeat(Math.round((end - start) * 14)), translated: "",
    medium: "media", startTime: start, endTime: end,
    attachments: { [SOURCE_ID]: { type: "audio", url: CLIP } },
  } as unknown as CellData
}
/** Ten lines, 5 s each, of one recording: line n is [5(n-1), 5n). */
const tiled = () => Array.from({ length: 10 }, (_, i) => section(`s${i + 1}`, i * 5, i * 5 + 5))
const session = { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"]
const master = (): RollingAudio => [...RollingAudio.instances].reverse().find((a) => a.src === CLIP)!
const cellNow = (): string | null => {
  const st = getQueueState()
  return "cellId" in st ? (st.cellId ?? null) : null
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  RollingAudio.instances = []
  vi.stubGlobal("Audio", RollingAudio)
  vi.useFakeTimers()
  setQueueTimingMode("audioFirst")
})
afterEach(() => {
  stopQueue()
  setQueueTimingMode("dubbing")
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("Play selected, following the recordings: each jump lands at the part's end (question 152)", () => {
  it("lines 2, 5 and 10: the recording is never heard more than a few ms past a chosen line's part", async () => {
    const all = tiled()
    startQueue({ cells: all.filter((c) => ["s2", "s5", "s10"].includes(c.id)), projectId: "p1", session, snapshot: true }, 0, true)
    await flush()
    expect(cellNow()).toBe("s2")
    // Step the clock in 7 ms steps (off the 60 ms beat) through the run.
    for (let i = 0; i < 2_400 && getQueueState().kind !== "idle"; i++) await vi.advanceTimersByTimeAsync(7)
    expect(getQueueState().kind, "the run stops by itself").toBe("idle")
    const parts = [[5, 10], [20, 25], [45, 50]]
    // (Merged with AQU-2501: the original plays on two players, each line's
    // part on the one made ready for it, and a player let go loses its src:
    // every player's stretches, all of this one recording.)
    const stretches = RollingAudio.instances.flatMap((a) => a.heard).filter((h) => h.to - h.from > 0.0005)
    for (const h of stretches) {
      const part = parts.find(([a, b]) => h.from >= a - 0.001 && h.from < b)
      expect(part, `heard from ${h.from}`).toBeDefined()
      expect(h.to - part![1], `heard ${h.from}–${h.to}: past the part's end`).toBeLessThan(0.008)
    }
    // All three parts were heard, through to (all but) their ends.
    for (const [a, b] of parts) {
      expect(stretches.some((h) => h.from <= a + 0.001 && h.to >= b - 0.01), `part ${a}–${b} heard`).toBe(true)
    }
  })

  it("Play all over neighbouring lines still runs straight on: no seek at the seam", async () => {
    startQueue({ cells: tiled().slice(0, 3), projectId: "p1", session }, 0, true)
    await flush()
    for (let i = 0; i < 2_000 && cellNow() !== "s3"; i++) await vi.advanceTimersByTimeAsync(7)
    expect(cellNow()).toBe("s3")
    expect(master().heard, "one stretch, still playing: never sought or paused").toHaveLength(1)
  })
})
