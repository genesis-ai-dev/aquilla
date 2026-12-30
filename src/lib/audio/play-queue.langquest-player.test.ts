// AQU-2266: at another speed every take plays on a player, and a player can be
// slow to start. A LangQuest version's card waits for the one before it to
// finish (they talked over each other); separate takes a person laid over each
// other still sound together, each at its own moment.
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { setQueueAudibility, setQueueRate, setQueueTimingMode, startQueue, stopQueue, type PlayContext } from "./play-queue"
import type { CellData } from "@/hooks/useCells"
import { queueAudioNow, withQueueAudioContext } from "./__fixtures__/queue-audio-context"

withQueueAudioContext()

/** How long after it is told to play each clip starts, in real seconds. */
const lateBy = new Map<string, number>()
/** A player that plays in real time, `lateBy` its clip after it is told to. */
class Player {
  static all: Player[] = []
  duration = 600
  paused = true
  muted = false
  volume = 1
  playbackRate = 1
  readyState = 4
  error = null
  preload = ""
  from: number | null = null
  until: number | null = null
  private pos = 0
  onended = null
  onerror = null
  ontimeupdate = null
  onloadedmetadata: (() => void) | null = null
  oncanplay = null
  readonly name: string
  src: string
  constructor(src: string) {
    this.src = src
    this.name = nameOf(src)
    Player.all.push(this)
    queueMicrotask(() => this.onloadedmetadata?.())
  }
  get currentTime(): number {
    return this.paused || this.from == null ? this.pos : this.pos + Math.max(0, queueAudioNow() - this.from) * this.playbackRate
  }
  set currentTime(v: number) {
    this.pos = v
  }
  async play(): Promise<void> {
    if (!this.paused) return
    this.paused = false
    this.from = queueAudioNow() + (lateBy.get(this.name) ?? 0)
  }
  pause(): void {
    if (this.paused) return
    this.pos = this.currentTime
    this.paused = true
    this.until = queueAudioNow()
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === "canplay" || type === "seeked") queueMicrotask(fn)
  }
  removeEventListener(): void {}
}
const nameOf = (src: string) => /\/(\w+)\.webm/.exec(src)?.[1] ?? ""
/** When a clip was heard: its start, its end, and where on it it began. */
const heard = (name: string) => {
  const p = Player.all.find((a) => a.name === name && a.from != null)
  return p ? { from: p.from!, until: p.until, played: p.currentTime } : null
}

const att = (name: string, ms: number, more: object = {}) => ({ type: "audio", url: `http://audio.test/${name}.webm`, slot: "recording", durationMs: ms, ...more })
const lineOf = (id: string, attachments: Record<string, unknown>) => ({
  id, fileId: "f1", original: "words", translated: "", medium: "text", selectedAudioId: Object.keys(attachments)[0], attachments,
})
const ctx = (cells: unknown[]): PlayContext => ({
  cells: cells as CellData[], projectId: "p1", session: { jwt: "t", username: "dev", createdAt: "" } as PlayContext["session"],
})
const until = (name: string) => vi.waitFor(() => { if (heard(name)?.until == null) throw new Error(name) }, { timeout: 6000, interval: 10 })

beforeEach(() => {
  Player.all = []
  lateBy.clear()
  vi.stubGlobal("Audio", Player)
  setQueueAudibility({ source: true, target: true })
  setQueueTimingMode("audioFirst")
})
afterEach(() => {
  stopQueue()
  setQueueRate(1)
  setQueueTimingMode("dubbing")
})

it("a card waits for the one before it, late as that one started, and then plays whole", async () => {
  lateBy.set("one", 0.25)
  lateBy.set("two", 0.25)
  const version = lineOf("v", {
    "lq-v-t-c": att("one", 900), "lq-v-t-b": att("two", 900, { pieceOf: "lq-v-t-c" }), "lq-v-t-a": att("three", 900, { pieceOf: "lq-v-t-c" }),
  })
  setQueueRate(1.5)
  startQueue(ctx([version, lineOf("n", { "audio-n-1-a.webm": att("next", 900) })]), 0)
  await until("next")
  const order = ["one", "two", "three", "next"].map((n) => heard(n)!)
  for (const [i, clip] of order.entries()) {
    expect(clip.played).toBeGreaterThan(0.85)
    // The next line's take comes in on the clock, as after any take.
    if (i === 0 || i === 3) continue
    expect(clip.from - order[i - 1].until!).toBeGreaterThan(-0.03)
    // …and no longer than it has to.
    expect(clip.from - order[i - 1].until!).toBeLessThan((lateBy.get(["one", "two", "three"][i]) ?? 0) + 0.1)
  }
}, 15_000)

it("a first card stuck for good is given up on once: the others play once each, then the next line", async () => {
  lateBy.set("one", 1000)
  // Late itself, so the wait moves on to it and off the stuck one.
  lateBy.set("two", 0.25)
  const version = lineOf("v", {
    "lq-v-t-c": att("one", 900), "lq-v-t-b": att("two", 900, { pieceOf: "lq-v-t-c" }), "lq-v-t-a": att("three", 900, { pieceOf: "lq-v-t-c" }),
  })
  setQueueRate(1.5)
  startQueue(ctx([version, lineOf("n", { "audio-n-1-a.webm": att("next", 900) })]), 0)
  await vi.waitFor(() => { if (heard("next")?.until == null) throw new Error("next") }, { timeout: 20_000, interval: 20 })
  for (const name of ["two", "three", "next"]) expect(Player.all.filter((a) => a.name === name && a.from != null)).toHaveLength(1)
  expect(heard("two")!.from).toBeLessThan(heard("three")!.from)
}, 25_000)

it("a page that freezes as one card hands over to the next never plays the end of a card again", async () => {
  lateBy.set("one", 0.25)
  lateBy.set("two", 0.25)
  const version = lineOf("v", {
    "lq-v-t-c": att("one", 300), "lq-v-t-b": att("two", 300, { pieceOf: "lq-v-t-c" }), "lq-v-t-a": att("three", 300, { pieceOf: "lq-v-t-c" }),
  })
  setQueueRate(1.5)
  startQueue(ctx([version, lineOf("n", { "audio-n-1-a.webm": att("next", 300) })]), 0)
  await vi.waitFor(() => { if (!heard("one")) throw new Error("one") }, { timeout: 4000, interval: 2 })
  // Just before the first card's end.
  setTimeout(() => { const end = performance.now() + 30; while (performance.now() < end); }, 430)
  await until("next")
  for (const name of ["one", "two", "three", "next"]) expect(Player.all.filter((a) => a.name === name && a.from != null)).toHaveLength(1)
}, 15_000)

it("separate takes laid over each other still sound together, at their own moments", async () => {
  lateBy.set("first", 0.25)
  // The second line's take pulled back over the end of the first's.
  const cells = [lineOf("a", { "audio-a-1-a.webm": att("first", 1500) }), lineOf("b", { "audio-b-1-a.webm": att("second", 900, { recordingsOffsetMs: -600 }) })]
  setQueueRate(1.5)
  startQueue(ctx(cells), 0)
  await until("second")
  // 0.9 s in at 1.5x, on the clock, however late the first one started.
  expect(heard("second")!.from - (heard("first")!.from - 0.25)).toBeCloseTo(0.6, 1)
  expect(heard("second")!.from).toBeLessThan(heard("first")!.until!)
}, 15_000)
