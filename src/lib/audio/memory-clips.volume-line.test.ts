// AQU-2668 × AQU-2471: a take played FROM MEMORY (a decoded buffer, no player)
// follows its volume line as a routed player does: the buffer goes through its
// fade node, then a line node carrying the line as automation on the shared
// context, from the moment it is scheduled to start (mixer.ts
// `scheduleClipLevel`). Where the line can't be scheduled it plays flat at
// the line's average, never silent.
//
// With AQU-2501 the buffer's parts first go through the voice's EDGE gain (its
// few-ms fade at a pause or a join), so the chain is
// buffer → edge → fades → line → track; and a take whose level changes while
// it plays (`setLevel`) gets its line node then.

import { afterEach, describe, expect, it, vi } from "vitest"
import { createMemoryVoice, wholeSound } from "./memory-clips"
import { __resetMixerForTests, clipLevelOf } from "./mixer"
import { getOutputContext, resetOutputContextForTests } from "./output-context"
import { lineDbAt } from "./volume-line"
import { setLowMemoryMode } from "@/lib/perf/low-memory"

type Call = { node: string; op: string; v?: number; t?: number; to?: string }

function stubContext(opts: { noExpRamp?: boolean } = {}) {
  const calls: Call[] = []
  const ctx = { state: "running", currentTime: 10, destination: { name: "out" } } as Record<string, unknown>
  let gains = 0
  const node = (name: string) => ({
    name,
    gain: {
      value: 1,
      setValueAtTime: (v: number, t: number) => calls.push({ node: name, op: "set", v, t }),
      cancelScheduledValues: (t: number) => calls.push({ node: name, op: "cancel", t }),
      linearRampToValueAtTime: (v: number, t: number) => calls.push({ node: name, op: "lin", v, t }),
      ...(opts.noExpRamp ? {} : { exponentialRampToValueAtTime: (v: number, t: number) => calls.push({ node: name, op: "exp", v, t }) }),
    },
    threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
    connect: (to: { name?: string }) => calls.push({ node: name, op: "connect", to: to.name }),
    disconnect: () => {},
    start: (t: number, offset: number) => calls.push({ node: name, op: "start", t, v: offset }),
    stop: () => {},
    buffer: null as unknown,
    onended: null as unknown,
  })
  Object.assign(ctx, {
    createGain: () => node(`gain${gains++}`),
    createDynamicsCompressor: () => node("guard"),
    createBufferSource: () => node("buffer"),
    resume: () => Promise.resolve(),
  })
  vi.stubGlobal("AudioContext", function AC(this: unknown) { return ctx } as unknown as typeof AudioContext)
  // The app's one context, made (as a tap makes it) before anything plays.
  getOutputContext()
  return { calls, ctx }
}

const buffer = { duration: 4, length: 4 * 48000, numberOfChannels: 1, sampleRate: 48000 } as AudioBuffer
const line = [{ atMs: 1000, db: 0 }, { atMs: 2000, db: -10, curve: 0.5 }, { atMs: 3000, db: 12 }]
const amp = (db: number) => Math.pow(10, db / 20)
/** The take's fade node: what the voice's edge gain (the buffer's own target) feeds. */
const fadeNodeOf = (calls: Call[]): string => {
  const edge = calls.find((c) => c.node === "buffer" && c.op === "connect")!.to!
  return calls.find((c) => c.node === edge && c.op === "connect")!.to!
}

afterEach(() => {
  vi.unstubAllGlobals()
  setLowMemoryMode("auto")
  __resetMixerForTests()
  resetOutputContextForTests()
})

describe("a take with a volume line, played from memory", () => {
  it("goes buffer → fades → line node → track, and the line node follows the line from where it starts", () => {
    const { calls } = stubContext()
    const level = clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000, fadeInMs: 100 })
    const voice = createMemoryVoice({ sound: wholeSound(buffer), trackKey: "recording", level, atSec: 1.5, stopAtSec: 3, muted: false })!
    expect(voice).not.toBeNull()
    voice.play()
    const start = calls.find((c) => c.op === "start")!
    // The fade node feeds a second gain node: the line node.
    const fadeNode = fadeNodeOf(calls)
    const lineNode = calls.find((c) => c.node === fadeNode && c.op === "connect")!.to!
    expect(lineNode).not.toBe(fadeNode)
    expect(lineNode).toMatch(/^gain/)
    // Its schedule from play (made again from the last cancel; it was held while paused).
    const all = calls.filter((c) => c.node === lineNode)
    const mine = all.slice(all.map((c) => c.op).lastIndexOf("cancel"))
    // Its level where the clip starts, at the moment it starts.
    const set = mine.find((c) => c.op === "set")!
    expect(set.t).toBeCloseTo(start.t!, 9)
    expect(set.v).toBeCloseTo(amp(lineDbAt(line, 1500)), 6)
    // Every ramp lands on the line as drawn (the bend included), where the clip will be then.
    const ramps = mine.filter((c) => c.op === "exp")
    expect(ramps.length).toBeGreaterThan(8)
    for (const r of ramps) expect(r.v!).toBeCloseTo(amp(lineDbAt(line, (1.5 + r.t! - start.t!) * 1000)), 6)
    expect(ramps.at(-1)!.v).toBeCloseTo(amp(12), 6)
    // The fade node carries the fades alone (no line level on it): 0 → 1 over the fade.
    const fade = calls.filter((c) => c.node === fadeNode && (c.op === "set" || c.op === "lin"))
    expect(Math.max(...fade.map((c) => c.v!))).toBeCloseTo(1, 9)
  })

  it("plays flat at the line's average where the line can't be scheduled (a weak device)", () => {
    setLowMemoryMode("on")
    const { calls } = stubContext()
    const level = clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 })!
    const voice = createMemoryVoice({ sound: wholeSound(buffer), trackKey: "recording", level, atSec: 1.5, stopAtSec: 3, muted: false })!
    voice.play()
    const fadeNode = fadeNodeOf(calls)
    expect(calls.some((c) => c.op === "exp")).toBe(false)
    const fadeSets = calls.filter((c) => c.node === fadeNode && c.op === "set")
    expect(fadeSets.at(-1)!.v).toBeCloseTo(amp(level.gainDb), 6)
  })

  it("a take with no line gets no line node, as before", () => {
    const { calls } = stubContext()
    const voice = createMemoryVoice({ sound: wholeSound(buffer), trackKey: "recording", level: clipLevelOf({ gainDb: -6 }), atSec: 0, stopAtSec: null, muted: false })!
    voice.play()
    const fadeNode = fadeNodeOf(calls)
    const next = calls.find((c) => c.node === fadeNode && c.op === "connect")!.to!
    // Straight onto the track's gain node (made with the graph, before this voice).
    expect(calls.filter((c) => c.node === next && (c.op === "set" || c.op === "exp"))).toHaveLength(0)
    expect(calls.filter((c) => c.node === fadeNode && c.op === "set").at(-1)!.v).toBeCloseTo(amp(-6), 6)
  })

  // AQU-2501 × AQU-2668: a take's level changed while it plays is heard from
  // now (`setLevel`). Given a line then, it gets its line node then, as a
  // routed player's is put in the first time its level has a line.
  it("a take given a line while it plays gets its line node then, and follows the line from where it is", () => {
    const { calls } = stubContext()
    const voice = createMemoryVoice({ sound: wholeSound(buffer), trackKey: "recording", level: clipLevelOf({ gainDb: -6 }), atSec: 1.5, stopAtSec: 3, muted: false })!
    voice.play()
    const fadeNode = fadeNodeOf(calls)
    const track = calls.find((c) => c.node === fadeNode && c.op === "connect")!.to!
    const before = calls.length
    voice.setLevel(clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 }))
    const since = calls.slice(before)
    // The fade node now feeds a new node, and that one feeds the track.
    const lineNode = since.find((c) => c.node === fadeNode && c.op === "connect")!.to!
    expect(lineNode).not.toBe(track)
    expect(since.find((c) => c.node === lineNode && c.op === "connect")!.to).toBe(track)
    // It carries the line as drawn; the fade node no longer carries a volume.
    const ramps = since.filter((c) => c.node === lineNode && c.op === "exp")
    expect(ramps.length).toBeGreaterThan(8)
    expect(ramps.at(-1)!.v).toBeCloseTo(amp(12), 6)
    expect(since.filter((c) => c.node === fadeNode && c.op === "set").at(-1)!.v).toBeCloseTo(1, 9)
  })
})
