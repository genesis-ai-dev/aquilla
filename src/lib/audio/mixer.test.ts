// AQU-2327 slice 8: the one mixer's level arithmetic, and that nothing is
// routed where there is no AudioContext (every element keeps its volume).
import { afterEach, describe, expect, it, vi } from "vitest"
import { __resetMixerForTests, clipLevelOf, joinedLevelsOf, levelAt, mixElement, partsLine, mixerInput, isMixed, playUnmixed, setPlayerMuted, setPlayerVolume, setTrackGainDb } from "./mixer"
import { resetOutputContextForTests } from "./output-context"
import { applyClipLevelPcm, guardPeak, hasClipLevel } from "@/lib/export/clip-level"
import { CEILING_HEADROOM, ceilingCurve } from "./peak-guard"
import { lineDbAt } from "./volume-line"
import { setLowMemoryMode } from "@/lib/perf/low-memory"
import { lineAverageDb, SILENCE_FLOOR_DB } from "./volume-line"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  __resetMixerForTests()
  resetOutputContextForTests()
})

describe("a take's level", () => {
  it("is read off the take, and absent when flat", () => {
    expect(clipLevelOf({ gainDb: null })).toBeNull()
    expect(clipLevelOf({ gainDb: -6, trimStartMs: 500, trimEndMs: 2500 })).toEqual({ gainDb: -6, fadeInSec: 0, fadeOutSec: 0, startSec: 0.5, endSec: 2.5 })
  })

  it("is the volume, with fades inside the kept part", () => {
    const l = { gainDb: 6, fadeInSec: 0.5, fadeOutSec: 0.5, startSec: 1, endSec: 3 }
    const g = Math.pow(10, 6 / 20)
    expect(levelAt(1, l)).toBe(0)
    expect(levelAt(1.25, l)).toBeCloseTo(g / 2, 5)
    expect(levelAt(2, l)).toBeCloseTo(g, 5)
    expect(levelAt(3, l)).toBe(0)
  })

  it("still gives a one-off player somewhere to play when the context has no compressor", () => {
    // The chip's Play goes through mixerInput(); a context without
    // createDynamicsCompressor used to throw there and silence every chip.
    const connections: string[] = []
    const node = (name: string) => ({ name, gain: { value: 1 }, connect: (to: { name?: string }) => connections.push(`${name}→${to.name ?? "out"}`) })
    vi.stubGlobal("AudioContext", function AC(this: unknown) {
      return { state: "running", currentTime: 0, destination: { name: "out" }, createGain: () => node("gain"), resume: () => Promise.resolve() }
    } as unknown as typeof AudioContext)
    expect(() => mixerInput()).not.toThrow()
    expect(mixerInput()).not.toBeNull()
    expect(connections).toEqual(["gain→out"])
  })

  it("routes nothing without an AudioContext", () => {
    const el = { src: "blob:x", currentSrc: "blob:x" } as unknown as HTMLMediaElement
    expect(mixElement(el, "recording", null)).toBe(false)
    expect(isMixed(el)).toBe(false)
  })
})

// AQU-2494 (review, Nov 9): a cut take joined into one copy is levelled piece
// by piece, each where it sits in the copy.
describe("a joined copy's levels", () => {
  it("puts each piece's level on the copy's clock, after the silence left before it", () => {
    const levels = joinedLevelsOf([
      { start: 1, end: 2.5, att: { gainDb: 6, fadeInMs: 500, trimStartMs: 1000, trimEndMs: 2500 } },
      { start: 2.5, end: 5, gapBeforeSec: 0.5, att: { fadeOutMs: 500, trimStartMs: 2500, durationMs: 5000 } },
    ])
    expect(levels).toEqual([
      { gainDb: 6, fadeInSec: 0.5, fadeOutSec: 0, startSec: 0, endSec: 1.5 },
      { gainDb: 0, fadeInSec: 0, fadeOutSec: 0.5, startSec: 2, endSec: 4.5 },
    ])
    const g = Math.pow(10, 6 / 20)
    expect(levelAt(0.25, levels!)).toBeCloseTo(g / 2, 5)
    expect(levelAt(1.4, levels!)).toBeCloseTo(g, 5)
    // The second piece starts at its own level, where it begins.
    expect(levelAt(2, levels!)).toBe(1)
    expect(levelAt(4.25, levels!)).toBeCloseTo(0.5, 5)
    expect(levelAt(4.5, levels!)).toBe(0)
  })

  it("is absent when every piece plays as recorded", () => {
    expect(joinedLevelsOf([{ start: 0, end: 1, att: {} }, { start: 1, end: 2, att: undefined }])).toBeNull()
  })
})

// AQU-2494 (review, Nov 9): a player that plays straight to the output (the
// context asleep, a streamed take) carries its take's level on its own volume,
// as AQU-2471's does — here for a cut take's pieces too, each at its own level.
describe("a player straight to the output", () => {
  class FakePlayer {
    paused = true
    ended = false
    volume = 1
    muted = false
    playbackRate = 1
    src = "http://stream.test/take.webm"
    currentSrc = "http://stream.test/take.webm"
    private pos = 0
    private since = 0
    private listeners = new Map<string, Set<() => void>>()
    get currentTime(): number { return this.paused ? this.pos : this.pos + ((Date.now() - this.since) / 1000) * this.playbackRate }
    set currentTime(v: number) { this.pos = v; this.since = Date.now(); this.emit("seeked") }
    addEventListener(type: string, fn: () => void) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type)!.add(fn)
    }
    play() { this.since = Date.now(); this.paused = false; this.emit("play"); this.emit("playing") }
    pause() { this.pos = this.currentTime; this.paused = true; this.emit("pause") }
    private emit(type: string) { for (const fn of [...(this.listeners.get(type) ?? [])]) fn() }
  }

  it("turns a take down, but never raises one above as recorded", () => {
    const el = new FakePlayer()
    playUnmixed(el as unknown as HTMLMediaElement, { gainDb: -6, fadeInSec: 0, fadeOutSec: 0, startSec: 0, endSec: 2 }, 1)
    expect(el.volume).toBeCloseTo(Math.pow(10, -6 / 20), 5)
    const raised = new FakePlayer()
    playUnmixed(raised as unknown as HTMLMediaElement, { gainDb: 9, fadeInSec: 0, fadeOutSec: 0, startSec: 0, endSec: 2 }, 1)
    expect(raised.volume).toBe(1)
  })

  it("steps from one piece of a cut take to the next within a step of where it begins", () => {
    vi.useFakeTimers()
    const el = new FakePlayer()
    const levels = joinedLevelsOf([
      { start: 0, end: 1, att: { gainDb: -6, trimEndMs: 1000 } },
      { start: 1, end: 2, att: { gainDb: -12, fadeOutMs: 200, trimStartMs: 1000, trimEndMs: 2000 } },
    ])!
    playUnmixed(el as unknown as HTMLMediaElement, levels, 1)
    el.play()
    vi.advanceTimersByTime(500)
    expect(el.volume).toBeCloseTo(Math.pow(10, -6 / 20), 5)
    vi.advanceTimersByTime(520)
    // 1.02 s: the second piece, at its own level.
    expect(el.volume).toBeCloseTo(Math.pow(10, -12 / 20), 5)
    vi.advanceTimersByTime(880)
    // 1.9 s: half way down its fade-out.
    expect(el.volume).toBeLessThanOrEqual(Math.pow(10, -12 / 20) * 0.5 + 0.02)
  })

  it("follows the main volume, and is muted at 0 (iPhone and iPad ignore a player's volume)", () => {
    const el = new FakePlayer()
    setPlayerMuted(el as unknown as HTMLMediaElement, false)
    playUnmixed(el as unknown as HTMLMediaElement, { gainDb: -6, fadeInSec: 0, fadeOutSec: 0, startSec: 0, endSec: 2 }, 0.5)
    expect(el.volume).toBeCloseTo(0.5 * Math.pow(10, -6 / 20), 5)
    expect(el.muted).toBe(false)
    setPlayerVolume(el as unknown as HTMLMediaElement, 0)
    expect(el.muted).toBe(true)
    setPlayerVolume(el as unknown as HTMLMediaElement, 1)
    expect(el.muted).toBe(false)
    expect(el.volume).toBeCloseTo(Math.pow(10, -6 / 20), 5)
  })

  // AQU-2798 (bot walk, Dec 1): an imported film's Source audio streams from
  // the sync server, so it never goes through the mixer; the film row's
  // slider at −∞ left it playing at full.
  describe("its track's volume", () => {
    const stream = () => {
      const el = new FakePlayer()
      const media = el as unknown as HTMLMediaElement
      expect(mixElement(media, "source", null)).toBe(false)
      return { el, media }
    }

    it("turns it down as the track's fader moves, while it plays", () => {
      const { el, media } = stream()
      playUnmixed(media, null, 1)
      el.play()
      expect(el.volume).toBe(1)
      setTrackGainDb("source", -6)
      expect(el.volume).toBeCloseTo(Math.pow(10, -6 / 20), 5)
      setTrackGainDb("source", 0)
      expect(el.volume).toBe(1)
    })

    it("is silent and muted at −∞, and un-muted when it comes back", () => {
      const { el, media } = stream()
      playUnmixed(media, null, 1)
      setTrackGainDb("source", -Infinity)
      expect(el.volume).toBe(0)
      expect(el.muted).toBe(true) // iPhone and iPad ignore a player's volume
      setTrackGainDb("source", -3)
      expect(el.muted).toBe(false)
      expect(el.volume).toBeCloseTo(Math.pow(10, -3 / 20), 5)
    })

    it("starts at the track's level when the fader was set before Play", () => {
      setTrackGainDb("source", -Infinity)
      const { el, media } = stream()
      playUnmixed(media, null, 1)
      expect(el.volume).toBe(0)
      expect(el.muted).toBe(true)
    })

    it("never raises it above as recorded, and multiplies with the take's level and the main volume", () => {
      const { el, media } = stream()
      setTrackGainDb("source", 6)
      playUnmixed(media, null, 1)
      expect(el.volume).toBe(1)
      setTrackGainDb("source", -6)
      setPlayerVolume(media, 0.5)
      expect(el.volume).toBeCloseTo(0.5 * Math.pow(10, -6 / 20), 5)
      playUnmixed(media, { gainDb: -6, fadeInSec: 0, fadeOutSec: 0, startSec: 0, endSec: 2 }, 1)
      expect(el.volume).toBeCloseTo(Math.pow(10, -12 / 20), 5)
    })

    it("leaves a player on another track, and one its owner muted, alone", () => {
      const { el, media } = stream()
      playUnmixed(media, null, 1)
      const other = new FakePlayer()
      expect(mixElement(other as unknown as HTMLMediaElement, "recording", null)).toBe(false)
      playUnmixed(other as unknown as HTMLMediaElement, null, 1)
      el.muted = true // the owner's mute (the track's M)
      setTrackGainDb("source", -Infinity)
      setTrackGainDb("source", 0)
      expect(el.muted).toBe(true)
      expect(other.volume).toBe(1)
      expect(other.muted).toBe(false)
    })
  })
})

describe("a take's level in an export", () => {
  it("raises, lowers and fades the kept part, and leaves a flat take alone", () => {
    const kept = new Float32Array(100).fill(0.5)
    expect(applyClipLevelPcm(kept, 100, {})).toBe(kept)
    const out = applyClipLevelPcm(kept, 100, { gainDb: -6, fadeInMs: 100, fadeOutMs: 100 })
    expect(out[0]).toBe(0)
    expect(out[50]).toBeCloseTo(0.5 * Math.pow(10, -6 / 20), 5)
    expect(out[99]).toBeLessThan(0.05)
    expect(hasClipLevel({ gainDb: 0 })).toBe(false)
  })

  it("guards a summed peak below full scale instead of clipping it", () => {
    expect(guardPeak(0.5)).toBe(0.5)
    expect(guardPeak(1.8)).toBeLessThan(1)
    expect(guardPeak(-1.8)).toBeGreaterThan(-1)
  })

  it("plays a bent segment as its curve: a joined copy's parts come sampled into short straight ramps (Sam, Nov 30)", () => {
    const parts = [
      { gainDb: 0, fadeInSec: 0, fadeOutSec: 0, startSec: 0, endSec: 1, line: [{ atMs: 0, db: -12, curve: 0.6, shape: "s" as const }, { atMs: 1000, db: 0 }] },
      { gainDb: -3, fadeInSec: 0, fadeOutSec: 0, startSec: 1, endSec: 2 },
    ]
    const line = partsLine(parts)!
    expect(line.length).toBeGreaterThan(50)
    expect(line.every((p) => p.curve === undefined)).toBe(true)
    expect(levelAt(0.5, parts)).toBeCloseTo(Math.pow(10, lineDbAt(parts[0].line!, 500) / 20), 6)
  })

  it("puts the exports' ceiling after the limiter, so a +24 dB line never clips in playback (Sam, Nov 30)", () => {
    const connections: string[] = []
    let curve: Float32Array | null = null
    const node = (name: string) => ({
      name,
      gain: { value: 1 },
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
      set curve(c: Float32Array) { curve = c },
      connect: (to: { name?: string }) => connections.push(`${name}→${to.name ?? "out"}`),
    })
    let gains = 0
    vi.stubGlobal("AudioContext", function AC(this: unknown) {
      return {
        state: "running", currentTime: 0, destination: { name: "out" },
        createGain: () => node(`gain${gains++}`),
        createDynamicsCompressor: () => node("guard"),
        createWaveShaper: () => node("ceiling"),
        resume: () => Promise.resolve(),
      }
    } as unknown as typeof AudioContext)
    expect(mixerInput()).not.toBeNull()
    expect(connections).toEqual(["gain1→guard", "guard→gain0", "gain0→ceiling", "ceiling→out"])
    // The curve is guardPeak over ±CEILING_HEADROOM (the input comes in ÷ that).
    const c = curve!
    const at = (x: number) => c[Math.round(((x / CEILING_HEADROOM + 1) / 2) * (c.length - 1))]
    expect(at(0.5)).toBeCloseTo(0.5, 6)
    expect(at(2)).toBeCloseTo(guardPeak(2), 6)
    expect(Math.max(...c)).toBeLessThanOrEqual(1)
    expect(Math.min(...c)).toBeGreaterThanOrEqual(-1)
    expect(ceilingCurve().length).toBe(c.length)
  })
})

// AQU-2664: an evened-out take plays at the target — the mixer reads the same
// take-gain rule the exports do. The stages: correction, then the take's own
// volume and fades (its gain node), then the track, main and peak guard.
describe("an evened-out take on playback", () => {
  const evened = { loudnessLufs: -28, truePeakDb: -14, evenTargetLufs: -16 }

  it("reads its gain as its own volume plus the correction to the target", () => {
    expect(clipLevelOf(evened)).toEqual({ gainDb: 12, fadeInSec: 0, fadeOutSec: 0, startSec: 0, endSec: null })
    expect(clipLevelOf({ ...evened, gainDb: -3 })?.gainDb).toBeCloseTo(9, 6)
    // Cleared (no target): back to its own volume, or flat.
    expect(clipLevelOf({ ...evened, evenTargetLufs: null })).toBeNull()
    // The peak holds a raise back: -14 + 12 would pass -1 dBTP.
    expect(clipLevelOf({ loudnessLufs: -28, truePeakDb: -6, evenTargetLufs: -16 })?.gainDb).toBeCloseTo(5, 6)
  })

  it("sets the take's gain node to that gain", () => {
    const sets: Array<{ name: string; v: number }> = []
    const node = (name: string) => ({
      name,
      gain: { value: 1, setValueAtTime: (v: number) => sets.push({ name, v }), cancelScheduledValues: () => {}, linearRampToValueAtTime: () => {} },
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
      connect: () => {},
    })
    let gains = 0
    vi.stubGlobal("AudioContext", function AC(this: unknown) {
      return {
        state: "running", currentTime: 0, destination: { name: "out" },
        createGain: () => node(`gain${gains++}`),
        createDynamicsCompressor: () => node("guard"),
        createMediaElementSource: () => node("source"),
        resume: () => Promise.resolve(),
      }
    } as unknown as typeof AudioContext)
    const el = {
      src: "blob:x", currentSrc: "blob:x", currentTime: 0.5, paused: true, muted: false, playbackRate: 1, volume: 0.4,
      addEventListener: () => {},
    } as unknown as HTMLMediaElement
    expect(mixElement(el, "recording", clipLevelOf(evened))).toBe(true)
    // The last value set on a gain node is the take's own: +12 dB.
    expect(sets[sets.length - 1].v).toBeCloseTo(Math.pow(10, 12 / 20), 6)
    expect(el.volume).toBe(1)
  })
})

describe("an evened-out take in an export", () => {
  it("applies the same gain to its samples", () => {
    const kept = new Float32Array(10).fill(0.1)
    const att = { loudnessLufs: -28, truePeakDb: -14, evenTargetLufs: -16, gainDb: -2 }
    expect(hasClipLevel(att)).toBe(true)
    expect(applyClipLevelPcm(kept, 100, att)[5]).toBeCloseTo(0.1 * Math.pow(10, 10 / 20), 5)
    expect(hasClipLevel({ loudnessLufs: -28, truePeakDb: -14 })).toBe(false)
  })

  it("guards the SUM of the stages: a take turned up past full scale is held under it, not clipped", () => {
    // Evened to its -1 dBTP ceiling, then turned up +6 dB by hand.
    const kept = new Float32Array(10).fill(Math.pow(10, -13 / 20))
    const out = applyClipLevelPcm(kept, 100, { loudnessLufs: -28, truePeakDb: -13, evenTargetLufs: -16, gainDb: 6 })
    expect(out[5]).toBeLessThanOrEqual(1) // never past full scale
    expect(out[5]).toBeGreaterThan(0.891)
    // A modest over is bent under full scale rather than clipped flat.
    const near = applyClipLevelPcm(new Float32Array(4).fill(Math.pow(10, -13 / 20)), 100, { loudnessLufs: -28, truePeakDb: -13, evenTargetLufs: -16, gainDb: 0.5 })
    expect(near[0]).toBeLessThan(1)
    expect(near[0]).toBeGreaterThan(0.891)
    expect(out[5]).toBe(Math.fround(guardPeak(Math.pow(10, 5 / 20))))
  })
})


// AQU-2668: a take's volume LINE on playback. The line rides its own gain node
// after the take's fades (element → fades → line → track → main → guard),
// scheduled as automation on the shared context: the line as drawn (Sam,
// Nov 30: straight on screen), sampled every ~10 ms into exponential ramps,
// from where the element is now — at its start, after a seek, and after a hold.
describe("a take's volume line on playback", () => {
  const line = [{ atMs: 1000, db: 0 }, { atMs: 2000, db: -10 }, { atMs: 3000, db: 0 }]
  const amp = (db: number) => Math.pow(10, db / 20)
  const avg = lineAverageDb(line, 1000, 3000)

  type Call = { node: string; op: string; v?: number; t?: number }
  function stubContext(opts: { noExpRamp?: boolean; throwOnRamp?: boolean } = {}) {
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
        ...(opts.noExpRamp ? {} : {
          exponentialRampToValueAtTime: (v: number, t: number) => {
            if (opts.throwOnRamp) throw new RangeError("nope")
            calls.push({ node: name, op: "exp", v, t })
          },
        }),
      },
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
      connect: () => {},
      disconnect: () => {},
    })
    Object.assign(ctx, {
      createGain: () => node(`gain${gains++}`),
      createDynamicsCompressor: () => node("guard"),
      createMediaElementSource: () => node("source"),
      resume: () => Promise.resolve(),
    })
    vi.stubGlobal("AudioContext", function AC(this: unknown) { return ctx } as unknown as typeof AudioContext)
    return { calls, ctx }
  }
  function element(at: number, paused: boolean) {
    const listeners = new Map<string, () => void>()
    const el = {
      src: "blob:x", currentSrc: "blob:x", currentTime: at, paused, muted: false, playbackRate: 1, volume: 1,
      addEventListener: (ev: string, fn: () => void) => listeners.set(ev, fn),
    }
    return { el: el as unknown as HTMLMediaElement & { currentTime: number; paused: boolean }, fire: (ev: string) => listeners.get(ev)?.() }
  }
  // The line node is the gain node made for the take after its fade node.
  const lineNode = (calls: Call[]) => calls.filter((c) => c.op === "exp").at(-1)?.node ?? calls.filter((c) => c.op === "set").at(-1)?.node

  it("reads the line onto the take's level, correction included, with its average as the fallback", () => {
    const l = clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000, loudnessLufs: -24, truePeakDb: -12, evenTargetLufs: -16 })!
    // The correction raises the line's level and keeps the shape drawn from its own points.
    for (const ms of [1000, 1500, 2000, 2700, 3000]) expect(lineDbAt(l.line, ms)).toBeCloseTo(8 + lineDbAt(line, ms), 2)
    expect(l.gainDb).toBeCloseTo(8 + lineAverageDb(line, 1000, 3000), 6)
    expect(levelAt(1.5, l)).toBeCloseTo(amp(8 + lineDbAt(line, 1500)), 3)
    // A take with only a line (0 dB average, no fades) still has a level.
    expect(clipLevelOf({ gainPoints: [{ atMs: 0, db: 3 }, { atMs: 1000, db: -3 }], trimEndMs: 1000 })).not.toBeNull()
  })

  it("schedules the line from the take's start: its level now, then a ramp to each point ahead", () => {
    const { calls } = stubContext()
    const { el } = element(1.5, false)
    expect(mixElement(el, "recording", clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 }))).toBe(true)
    const node = lineNode(calls)!
    const mine = calls.filter((c) => c.node === node)
    expect(mine[0].op).toBe("cancel")
    expect(mine.find((c) => c.op === "set")!.v).toBeCloseTo(amp(lineDbAt(line, 1500)), 6)
    // Each ramp lands on the line as drawn, where the take will be then; the
    // points themselves are among them.
    const ramps = mine.filter((c) => c.op === "exp")
    for (const r of ramps) expect(r.v!).toBeCloseTo(amp(lineDbAt(line, (1.5 + r.t! - 10) * 1000)), 6)
    expect(ramps.some((r) => Math.abs(r.t! - 10.5) < 1e-9 && Math.abs(r.v! - amp(-10)) < 1e-9)).toBe(true)
    expect(ramps.at(-1)!.t).toBeCloseTo(11.5, 9)
    expect(ramps.at(-1)!.v).toBeCloseTo(1, 9)
  })

  // Review (Nov 30): a joined copy's parts meet at one moment. The second
  // point there is a STEP (set just after), never a second ramp to the same
  // time, which a browser would let replace the first.
  it("plays a joined copy's parts back to back, stepping where the next begins", () => {
    const parts = [
      { gainDb: -6, fadeInSec: 0, fadeOutSec: 0, startSec: 0, endSec: 1 },
      { gainDb: 0, fadeInSec: 0, fadeOutSec: 0, startSec: 1, endSec: 2, line: [{ atMs: 1000, db: 6 }, { atMs: 2000, db: 0 }] },
    ]
    const pl = partsLine(parts)!
    expect(pl.slice(0, 3)).toEqual([{ atMs: 0, db: -6 }, { atMs: 1000, db: -6 }, { atMs: 1000, db: 6 }])
    expect(pl.at(-1)).toEqual({ atMs: 2000, db: 0 })
    for (const p of pl.slice(3)) expect(p.db).toBeCloseTo(lineDbAt(parts[1].line!, p.atMs), 6)
    const { calls } = stubContext()
    const { el } = element(0, false)
    expect(mixElement(el, "recording", parts)).toBe(true)
    const node = lineNode(calls)!
    const mine = calls.filter((c) => c.node === node && (c.op === "exp" || c.op === "set"))
    const atStep = mine.filter((c) => Math.abs(c.t! - 11) < 0.001)
    expect(atStep.map((c) => [c.op, Math.round(c.v! * 1e6) / 1e6])).toEqual([
      ["exp", Math.round(amp(-6) * 1e6) / 1e6],
      ["set", Math.round(amp(6) * 1e6) / 1e6],
    ])
    expect(atStep[1].t!).toBeGreaterThan(atStep[0].t!)
    expect(mine.filter((c) => c.op === "exp" && Math.abs(c.t! - 11) < 0.001)).toHaveLength(1)
  })

  it("holds at the line's level on pause, and picks the line up again from there on resume", () => {
    const { calls, ctx } = stubContext()
    const { el, fire } = element(1.2, false)
    mixElement(el, "recording", clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 }))
    const node = lineNode(calls)!
    calls.length = 0
    el.paused = true
    el.currentTime = 2.5
    ctx.currentTime = 20
    fire("pause")
    const held = calls.filter((c) => c.node === node)
    expect(held.map((c) => c.op)).toEqual(["cancel", "set"])
    expect(held[1].v).toBeCloseTo(amp(lineDbAt(line, 2500)), 6)
    calls.length = 0
    el.paused = false
    fire("play")
    const resumed = calls.filter((c) => c.node === node)
    expect(resumed.slice(0, 3).map((c) => c.op)).toEqual(["cancel", "set", "exp"])
    expect(resumed.at(-1)!.t).toBeCloseTo(20.5, 6)
    expect(resumed.at(-1)!.v).toBeCloseTo(1, 6)
  })

  it("re-schedules from the new place after a seek", () => {
    const { calls } = stubContext()
    const { el, fire } = element(1.0, false)
    mixElement(el, "recording", clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 }))
    const node = lineNode(calls)!
    calls.length = 0
    el.currentTime = 2.0
    fire("seeked")
    const mine = calls.filter((c) => c.node === node)
    expect(mine.find((c) => c.op === "set")!.v).toBeCloseTo(amp(-10), 6)
    // Nothing behind the new place is scheduled: only what is ahead of 2 s.
    const exps = mine.filter((c) => c.op === "exp")
    expect(exps.every((c) => c.t! > 10)).toBe(true)
    expect(exps.at(-1)!.v).toBeCloseTo(1, 9)
  })

  it("plays at the line's average when the context can't schedule it (no ramp, or a ramp that throws)", () => {
    for (const opts of [{ noExpRamp: true }, { throwOnRamp: true }]) {
      __resetMixerForTests()
      resetOutputContextForTests()
      const { calls } = stubContext(opts)
      const { el } = element(1.5, false)
      expect(mixElement(el, "recording", clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 }))).toBe(true)
      // The take's fade node carries the line's average gain; nothing ramps the line.
      expect(calls.filter((c) => c.op === "exp")).toHaveLength(0)
      const sets = calls.filter((c) => c.op === "set").map((c) => c.v!)
      expect(sets.some((v) => Math.abs(v - amp(avg)) < 1e-6)).toBe(true)
    }
  })

  it("plays at the line's average on a weak device", () => {
    setLowMemoryMode("on")
    try {
      const { calls } = stubContext()
      const { el } = element(1.5, false)
      mixElement(el, "recording", clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 }))
      expect(calls.filter((c) => c.op === "exp")).toHaveLength(0)
      expect(calls.filter((c) => c.op === "set").some((c) => Math.abs(c.v! - amp(avg)) < 1e-6)).toBe(true)
    } finally {
      setLowMemoryMode("auto")
    }
  })

  // Sam, Nov 19: a point can be silence (−∞, stored as null). An exponential
  // ramp can't reach 0, so it ramps to the −80 dB floor (board 75's), is set to 0 at the
  // point, and ramps up again from the floor when the line leaves silence.
  it("ramps into silence through the floor, is 0 at the point, and ramps out from the floor", () => {
    const floor = amp(SILENCE_FLOOR_DB)
    const { calls } = stubContext()
    const { el } = element(1.5, false)
    mixElement(el, "recording", clipLevelOf({ gainPoints: [{ atMs: 1000, db: 0 }, { atMs: 2000, db: null }, { atMs: 3000, db: 0 }], trimStartMs: 1000, trimEndMs: 3000 }))
    const node = lineNode(calls)!
    const mine = calls.filter((c) => c.node === node).slice(2)
    // Down along the line, never under the floor, to 0 at the point…
    const at = mine.filter((c) => Math.abs(c.t! - 10.5) < 1e-9)
    expect(at.map((c) => c.op)).toEqual(["exp", "set", "set"])
    expect(at[0].v).toBeCloseTo(floor, 12)
    expect(at[1].v).toBe(0)
    // …then up again from the floor.
    expect(at[2].v).toBeCloseTo(floor, 12)
    expect(mine.filter((c) => c.op === "exp").every((c) => c.v! >= floor - 1e-12)).toBe(true)
    expect(mine.at(-1)!.t).toBeCloseTo(11.5, 9)
    expect(mine.at(-1)!.v).toBeCloseTo(1, 9)
  })

  // Sam, Nov 19 (sample-level zoom): a point's time is kept to the microsecond.
  it("schedules a point at its exact time, to the microsecond", () => {
    const { calls } = stubContext()
    const { el } = element(1.0, false)
    mixElement(el, "recording", clipLevelOf({ gainPoints: [{ atMs: 0, db: 0 }, { atMs: 1234.567, db: -6 }], trimEndMs: 2000 }))
    const ramp = calls.filter((c) => c.op === "exp").at(-1)!
    expect(ramp.t).toBeCloseTo(10 + 0.234567, 9)
    expect(ramp.v).toBeCloseTo(amp(-6), 9)
  })

  it("starting inside silence holds 0, then leaves it from the floor", () => {
    const { calls } = stubContext()
    const { el } = element(0.5, false)
    mixElement(el, "recording", clipLevelOf({ gainPoints: [{ atMs: 0, db: null }, { atMs: 1000, db: null }, { atMs: 2000, db: 0 }], trimEndMs: 2000 }))
    const node = lineNode(calls)!
    const mine = calls.filter((c) => c.node === node)
    expect(mine.slice(0, 4).map((c) => c.op)).toEqual(["cancel", "set", "set", "exp"])
    expect(mine[1].v).toBe(0)
    expect(mine[2].v).toBeCloseTo(amp(SILENCE_FLOOR_DB), 12)
    expect(mine[2].t).toBeCloseTo(10.5, 9)
    expect(mine.at(-1)!.t).toBeCloseTo(11.5, 9)
  })

  // Review S2: low-memory mode switched on mid-session. The line node must
  // let go of its schedule (back to 1), or the line stacks on its average.
  it("switching to low-memory mode mid-play resets the line node, so only the average plays", () => {
    const { calls } = stubContext()
    const { el, fire } = element(1.5, false)
    mixElement(el, "recording", clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 }))
    const node = lineNode(calls)!
    calls.length = 0
    setLowMemoryMode("on")
    try {
      fire("seeked")
      const mine = calls.filter((c) => c.node === node)
      expect(mine.map((c) => c.op)).toEqual(["cancel", "set"])
      expect(mine[1].v).toBe(1)
      expect(calls.filter((c) => c.node !== node && c.op === "set").some((c) => Math.abs(c.v! - amp(avg)) < 1e-6)).toBe(true)
    } finally {
      setLowMemoryMode("auto")
    }
  })

  // Review S5: a failed node swap never leaves the take cut off the graph.
  it("a line node that can't be wired in leaves the take connected, flat at its average", () => {
    const links: string[] = []
    let gains = 0
    const sets: number[] = []
    const node = (name: string, failConnect = false) => ({
      name,
      gain: { value: 1, setValueAtTime: (v: number) => sets.push(v), cancelScheduledValues: () => {}, linearRampToValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
      connect: (to: { name?: string }) => {
        if (failConnect) throw new Error("no")
        links.push(`${name}→${to.name ?? "out"}`)
      },
      disconnect: () => { for (let i = links.length - 1; i >= 0; i--) if (links[i].startsWith(`${name}→`)) links.splice(i, 1) },
    })
    vi.stubGlobal("AudioContext", function AC(this: unknown) {
      return {
        state: "running", currentTime: 0, destination: { name: "out" },
        // master, the take's fade node, its track, then the line node (which won't connect).
        createGain: () => { const i = gains++; return node(`gain${i}`, i === 3) },
        createDynamicsCompressor: () => node("guard"),
        createMediaElementSource: () => node("source"),
        resume: () => Promise.resolve(),
      }
    } as unknown as typeof AudioContext)
    const { el } = element(1.5, false)
    expect(mixElement(el, "recording", clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 }))).toBe(true)
    expect(links).toContain("gain1→gain2")
    expect(sets.some((v) => Math.abs(v - amp(avg)) < 1e-6)).toBe(true)
  })

  it("a silent line plays silence where it can't be scheduled", () => {
    const l = clipLevelOf({ gainPoints: [{ atMs: 0, db: null }], trimEndMs: 1000 })!
    expect(l.gainDb).toBe(-Infinity)
    expect(levelAt(0.5, l)).toBe(0)
  })
})
