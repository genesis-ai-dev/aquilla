// AQU-2327 slice 8: the one mixer's level arithmetic, and that nothing is
// routed where there is no AudioContext (every element keeps its volume).
import { afterEach, describe, expect, it, vi } from "vitest"
import { __resetMixerForTests, clipLevelOf, joinedLevelsOf, levelAt, mixElement, mixerInput, isMixed, playUnmixed, setPlayerMuted, setPlayerVolume, setTrackGainDb, type ClipLevel } from "./mixer"
import { resetOutputContextForTests } from "./output-context"
import { applyClipLevelPcm, guardPeak, hasClipLevel } from "@/lib/export/clip-level"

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
      shapers: [] as { curve: Float32Array | null; oversample: string }[],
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
        const s = { ...node("shaper"), curve: null as Float32Array | null, oversample: "none" }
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
    // Right after the guard, a gain, and it feeds the hard limit.
    const after = made.connections.filter((c) => c.startsWith("guard→")).map((c) => c.split("→")[1])
    expect(after).toHaveLength(1)
    const makeup = made.gains.find((g) => g.name === after[0])!
    expect(makeup).toBeTruthy()
    expect(made.connections).toContain(`${makeup.name}→shaper`)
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
    // The guard feeds the limit (through its make-up's undoing, below), and
    // only the limit feeds the output.
    const afterGuard = made.connections.find((c) => c.startsWith("guard→"))!.split("→")[1]
    expect(made.connections).toContain(`${afterGuard}→shaper`)
    expect(made.connections.filter((c) => c.endsWith("→out"))).toEqual(["shaper→out"])
    const [limit] = made.shapers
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

