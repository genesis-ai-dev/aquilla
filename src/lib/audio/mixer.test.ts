// AQU-2327 slice 8: the one mixer's level arithmetic, and that nothing is
// routed where there is no AudioContext (every element keeps its volume).
import { afterEach, describe, expect, it, vi } from "vitest"
import { __resetMixerForTests, clipLevelOf, joinedLevelsOf, levelAt, mixElement, partsLine, mixerInput, isMixed, playUnmixed, setPlayerMuted, setPlayerVolume, setTrackGainDb, type ClipLevel } from "./mixer"
import { resetOutputContextForTests } from "./output-context"
import { applyClipLevelPcm, hasClipLevel } from "@/lib/export/clip-level"
import { CEILING_HEADROOM, ceilingCurve, guardPeak } from "./peak-guard"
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

// AQU-2471 (browser pass, Nov 9): the first clip after a quiet stretch faded in
// over a tenth of a second (its first 10 ms at 32% of its level). The cause is
// the peak guard: a compressor's detector starts closed, and a compressor made
// on a context that has already run a while is not run at all until its first
// sound arrives — which it then opens on. Shown against the real engine with an
// offline render (no device): a guard made 3 s into a context gives 0.33 0.49
// 0.63 0.75 0.85 … of the level in 10 ms steps; run on silence from the moment
// it is made, with its attack held slow while it settles, it gives the full
// level from the first sample, even for a sound that starts with it.
describe("the peak guard is open before the first sound reaches it (AQU-2471)", () => {
  type Scheduled = { value: number; time: number }
  const param = (value: number) => {
    const p = { value, scheduled: [] as Scheduled[], setValueAtTime(v: number, time: number) { p.scheduled.push({ value: v, time }); p.value = v } }
    return p
  }
  function fakeContext(currentTime: number) {
    const made = {
      connections: [] as string[],
      guard: null as null | { attack: ReturnType<typeof param> },
      sources: [] as { buffer: { data: Float32Array; duration: number } | null; startedAt: number | null }[],
      shapers: [] as { name: string; curve: Float32Array | null; oversample: string }[],
      gains: [] as { name: string; gain: ReturnType<typeof param> }[],
    }
    const node = (name: string) => {
      const n = { name, gain: param(1), connect: (to: { name?: string }) => made.connections.push(`${n.name}→${to.name ?? "?"}`) }
      return n
    }
    const ctx = {
      state: "running",
      currentTime,
      sampleRate: 48000,
      destination: { name: "out" },
      resume: () => Promise.resolve(),
      createGain: () => {
        const g = node(`gain${made.gains.length + 1}`)
        made.gains.push(g)
        return g
      },
      createWaveShaper: () => {
        // AQU-2668 with AQU-2471: the mixer makes two — the ceiling's knee,
        // and the hard limit after it — so each has its own name here.
        const s = { ...node(`shaper${made.shapers.length + 1}`), curve: null as Float32Array | null, oversample: "none" }
        made.shapers.push(s)
        return s
      },
      createDynamicsCompressor: () => {
        const g = { ...node("guard"), threshold: param(0), knee: param(0), ratio: param(0), attack: param(0), release: param(0) }
        made.guard = g
        return g
      },
      createBuffer: (_channels: number, length: number, rate: number) => {
        const data = new Float32Array(length)
        return { data, duration: length / rate }
      },
      createBufferSource: () => {
        const s = { ...node("silence"), buffer: null as null | { data: Float32Array; duration: number }, startedAt: null as number | null, start(when: number) { s.startedAt = when } }
        made.sources.push(s)
        return s
      },
    }
    vi.stubGlobal("AudioContext", function AC(this: unknown) { return ctx } as unknown as typeof AudioContext)
    return made
  }

  /** The one shaper that feeds the output: the hard limit. */
  const limitOf = (made: ReturnType<typeof fakeContext>) => {
    const intoOut = made.connections.filter((c) => c.endsWith("→out")).map((c) => c.split("→")[0])
    expect(intoOut).toHaveLength(1)
    return made.shapers.find((s) => s.name === intoOut[0])!
  }
  /** Every node `from` feeds, in order, down to the output. */
  const chainFrom = (made: ReturnType<typeof fakeContext>, from: string): string[] => {
    const chain: string[] = []
    let at: string | undefined = from
    while (at && at !== "out") {
      const here: string = at
      at = made.connections.find((c) => c.startsWith(`${here}→`))?.split("→")[1]
      if (at) chain.push(at)
    }
    return chain
  }

  it("a guard made on a context that has run a while is run on silence from that moment", () => {
    const made = fakeContext(5)
    expect(mixerInput()).not.toBeNull()
    expect(made.sources).toHaveLength(1)
    const silence = made.sources[0]
    expect(made.connections).toContain("silence→guard")
    expect(silence.startedAt).toBe(5)
    // Digital silence, for as long as the guard takes to settle and more.
    expect(silence.buffer!.data.every((v) => v === 0)).toBe(true)
    expect(silence.buffer!.duration).toBeGreaterThanOrEqual(0.1)
  })

  it("its attack is held slow while it settles, so a sound that starts with it is not pulled down, then guards as before", () => {
    const made = fakeContext(5)
    mixerInput()
    const attack = made.guard!.attack.scheduled
    expect(attack[0]).toEqual({ value: 1, time: 5 })
    expect(attack[1].value).toBe(0.001)
    expect(attack[1].time).toBeGreaterThan(5.05)
    expect(attack[1].time).toBeLessThanOrEqual(5.5)
    // …and the silence lasts until then.
    expect(5 + made.sources[0].buffer!.duration).toBeGreaterThanOrEqual(attack[1].time)
  })

  // AQU-2471 (browser pass 2, Nov 9): ten voices at 0.2 each (1.67 summed)
  // never passed 1.000 — the hard limit held — but 0.6–1.5% of the samples sat
  // ON it, about every 100 ms: audible distortion. The guard was letting the
  // sum through, for two reasons the Web Audio spec gives. Its attack (3 ms)
  // is slow against the engine's 6 ms look-ahead, so a peak that rises from a
  // released guard (the beats of ten tones, the 100 ms release) is not pulled
  // down in time; and a compressor applies an automatic make-up gain, (1/g)^0.6
  // where g is what it does to a full-scale sound — +0.57 dB with this
  // threshold and ratio — which lifts what it has held at −0.73 dB to −0.16 dB,
  // and every sound under the threshold with it. So: the fastest attack the
  // engine takes, and the make-up undone right after the guard (unity under
  // the threshold, as an export is; a held sum at −0.73 dB).
  it("holds a loud sum under the hard limit: the fastest attack, and its automatic make-up gain undone after it", () => {
    const made = fakeContext(5)
    mixerInput()
    expect(made.guard!.attack.scheduled.at(-1)!.value).toBe(0.001)
    // Right after the guard, a gain, and it feeds the hard limit — through
    // the ceiling's knee and nothing else (AQU-2668: the ceiling's own
    // scaling gain, then its shaper).
    const after = made.connections.filter((c) => c.startsWith("guard→")).map((c) => c.split("→")[1])
    expect(after).toHaveLength(1)
    const makeup = made.gains.find((g) => g.name === after[0])!
    expect(makeup).toBeTruthy()
    const limit = limitOf(made)
    const [ceilingIn, ceiling, last, ...rest] = chainFrom(made, makeup.name)
    expect(made.gains.some((g) => g.name === ceilingIn)).toBe(true)
    expect(made.shapers.some((s) => s.name === ceiling && s !== limit)).toBe(true)
    expect(last).toBe(limit.name)
    expect(rest).toEqual(["out"])
    // The spec's make-up for threshold −1 dB, ratio 20, no knee, undone.
    const fullRangeDb = -1 * (1 - 1 / 20)
    expect(makeup.gain.value).toBeCloseTo(Math.pow(10, (0.6 * fullRangeDb) / 20), 6)
    expect(20 * Math.log10(makeup.gain.value)).toBeCloseTo(-0.57, 2)
  })

  it("is made, and settling, once: asking again adds nothing", () => {
    const made = fakeContext(5)
    mixerInput()
    mixerInput("recording")
    expect(made.sources).toHaveLength(1)
  })

  // AQU-2471 (review, Nov 9), finding 7: while the guard settles its attack is
  // slow, so a sound over full scale in that window went out as it came (2.13
  // for a sound at twice full scale, in the offline render); and even settled,
  // the guard lets 1.03–1.07 through. Nothing may ever leave above full scale.
  it("its last stage is a plain hard limit at full scale, after the guard: nothing leaves above it", () => {
    const made = fakeContext(5)
    mixerInput()
    // The guard feeds the limit (through its make-up's undoing, above, and
    // AQU-2668's ceiling), and only the limit feeds the output.
    const limit = limitOf(made)
    expect(chainFrom(made, "guard").slice(-2)).toEqual([limit.name, "out"])
    expect(made.connections.filter((c) => c.endsWith("→out"))).toEqual([`${limit.name}→out`])
    expect(limit.oversample).toBe("none")
    // What a WaveShaperNode does with its curve, as the Web Audio spec states it.
    const shape = (curve: Float32Array, x: number): number => {
      const v = ((curve.length - 1) / 2) * (x + 1)
      if (v <= 0) return curve[0]
      if (v >= curve.length - 1) return curve[curve.length - 1]
      const k = Math.floor(v)
      const f = v - k
      return (1 - f) * curve[k] + f * curve[k + 1]
    }
    for (const [x, y] of [[2, 1], [-3, -1], [1.07, 1], [-1.03, -1], [1, 1], [0.5, 0.5], [-0.25, -0.25], [0.001, 0.001], [0, 0]]) {
      expect(shape(limit.curve!, x)).toBeCloseTo(y, 6)
    }
  })
})

// AQU-2471 (review, Nov 9), finding 5: a player straight to the output (the
// context asleep, a streamed take) shapes its fades on its own volume, in
// steps. They were 40 ms apart: a take with a 20 ms de-click fade-in sat at
// volume 0 for its first 40 ms — the first consonant gone — and then jumped
// to full in one go, the very step a fade is there to prevent.
describe("a player straight to the output follows its fades closely (review finding 5)", () => {
  /** A player whose position runs on the (fake) clock while it plays. */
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
  const take = (l: Partial<ClipLevel>): ClipLevel => ({ gainDb: 0, fadeInSec: 0, fadeOutSec: 0, startSec: 0, endSec: 2, ...l })
  /** Its volume each millisecond for `ms` milliseconds of playing. */
  const run = (el: FakePlayer, ms: number): number[] => {
    const seen = [el.volume]
    for (let i = 1; i <= ms; i++) {
      vi.advanceTimersByTime(1)
      seen.push(el.volume)
    }
    return seen
  }
  const largestStep = (seen: number[]) => Math.max(...seen.slice(1).map((v, i) => Math.abs(v - seen[i])))

  it("a 20 ms fade-in starts at the fade's own level, rises with it, and is at full level by its end — no silence and no jump to full", () => {
    vi.useFakeTimers()
    const el = new FakePlayer()
    const level = take({ fadeInSec: 0.02 })
    playUnmixed(el as unknown as HTMLMediaElement, level, 1)
    // Set before it starts: the first sample is at the fade's starting level.
    expect(el.volume).toBe(0)
    el.play()
    const seen = run(el, 40)
    // Never more than one step behind the fade.
    for (let ms = 0; ms <= 40; ms++) expect(seen[ms]).toBeGreaterThanOrEqual(levelAt(Math.max(0, ms - 10) / 1000, level) - 1e-9)
    expect(seen[10]).toBeGreaterThan(0)
    expect(seen[20]).toBe(1)
    expect(largestStep(seen)).toBeLessThanOrEqual(0.5 + 1e-9)
  })

  it("a 100 ms fade-in and fade-out move in steps of a tenth, not in two or three jumps", () => {
    vi.useFakeTimers()
    const el = new FakePlayer()
    const level = take({ fadeInSec: 0.1, fadeOutSec: 0.1, endSec: 0.5 })
    playUnmixed(el as unknown as HTMLMediaElement, level, 1)
    el.play()
    const seen = run(el, 500)
    expect(largestStep(seen.slice(0, 120))).toBeLessThanOrEqual(0.1 + 1e-9)
    expect(seen[110]).toBe(1)
    expect(largestStep(seen.slice(380))).toBeLessThanOrEqual(0.1 + 1e-9)
    expect(seen[500]).toBeLessThanOrEqual(0.1)
  })

  it("resumed partway into a fade, its volume is the fade's level there before it starts", () => {
    vi.useFakeTimers()
    const el = new FakePlayer()
    playUnmixed(el as unknown as HTMLMediaElement, take({ fadeInSec: 0.1 }), 0.8)
    el.currentTime = 0.05
    expect(el.volume).toBeCloseTo(0.8 * 0.5, 6)
    el.play()
    vi.advanceTimersByTime(30)
    expect(el.volume).toBeCloseTo(0.8 * 0.8, 6)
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

  // Review, Nov 27: a piece dragged back over the one before (AQU-2432) sits
  // where the joined copy and the memory spans put it, its level with it.
  it("puts a piece pulled back over the one before where it sounds", () => {
    const levels = joinedLevelsOf([
      { start: 0, end: 2, att: { trimEndMs: 2000 } },
      { start: 2, end: 4, overlapBeforeSec: 0.5, att: { fadeOutMs: 500, trimStartMs: 2000, trimEndMs: 4000 } },
    ])
    expect(levels![1]).toMatchObject({ startSec: 1.5, endSec: 3.5 })
    expect(levelAt(3.5, levels!)).toBe(0)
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
    const curves = new Map<string, Float32Array>()
    const node = (name: string) => ({
      name,
      gain: { value: 1 },
      threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 },
      set curve(c: Float32Array) { curves.set(name, c) },
      connect: (to: { name?: string }) => connections.push(`${name}→${to.name ?? "out"}`),
    })
    let gains = 0
    let shapers = 0
    vi.stubGlobal("AudioContext", function AC(this: unknown) {
      return {
        state: "running", currentTime: 0, destination: { name: "out" },
        createGain: () => node(`gain${gains++}`),
        createDynamicsCompressor: () => node("guard"),
        // The ceiling is made first; AQU-2471's hard limit, the last stage, after it.
        createWaveShaper: () => node(shapers++ === 0 ? "ceiling" : "limit"),
        resume: () => Promise.resolve(),
      }
    } as unknown as typeof AudioContext)
    expect(mixerInput()).not.toBeNull()
    // main volume (gain1) → limiter → its make-up undone (gain2, AQU-2471) →
    // the ceiling's scaling (gain0) → ceiling → hard limit (AQU-2471) → out.
    expect(connections).toEqual(["limit→out", "gain1→guard", "guard→gain2", "gain2→gain0", "gain0→ceiling", "ceiling→limit"])
    // The curve is guardPeak over ±CEILING_HEADROOM (the input comes in ÷ that).
    const c = curves.get("ceiling")!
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

  it("carries the SUM of the stages on the take's samples; the peak guard is where the clips meet, once", () => {
    // Evened to its -1 dBTP ceiling, then turned up +6 dB by hand: the take
    // carries the whole raise. AQU-2488: the export's one guard (as-heard/
    // peak-guard.ts) holds the file under full scale after the clips sum, as
    // the mixer's limiter does on playback (even-out-export.test.ts).
    const kept = new Float32Array(10).fill(Math.pow(10, -13 / 20))
    const out = applyClipLevelPcm(kept, 100, { loudnessLufs: -28, truePeakDb: -13, evenTargetLufs: -16, gainDb: 6 })
    expect(out[5]).toBeCloseTo(Math.pow(10, 5 / 20), 5)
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
        // master, the guard's make-up gain (AQU-2471), the take's fade node,
        // its track, then the line node (which won't connect).
        createGain: () => { const i = gains++; return node(`gain${i}`, i === 4) },
        createDynamicsCompressor: () => node("guard"),
        createMediaElementSource: () => node("source"),
        resume: () => Promise.resolve(),
      }
    } as unknown as typeof AudioContext)
    const { el } = element(1.5, false)
    expect(mixElement(el, "recording", clipLevelOf({ gainPoints: line, trimStartMs: 1000, trimEndMs: 3000 }))).toBe(true)
    // The fade node is back on its track.
    expect(links).toContain("gain2→gain3")
    expect(sets.some((v) => Math.abs(v - amp(avg)) < 1e-6)).toBe(true)
  })

  it("a silent line plays silence where it can't be scheduled", () => {
    const l = clipLevelOf({ gainPoints: [{ atMs: 0, db: null }], trimEndMs: 1000 })!
    expect(l.gainDb).toBe(-Infinity)
    expect(levelAt(0.5, l)).toBe(0)
  })
})
