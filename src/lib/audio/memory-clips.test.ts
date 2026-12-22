// AQU-2471 (Sam, Nov 9): short clips are decoded into memory and played from
// there. The memory is budgeted — about 256 MB on a computer, 64 MB on a phone
// or an iPad — counted as length × channels × 4, the least recently used going
// first. happy-dom has no AudioContext, so a small fake decodes "clips" into
// buffers of a stated size without allocating them.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  __decodedClipKeysForTests,
  __resetMemoryClipsForTests,
  bufferBytes,
  createMemoryVoice,
  decodeClipAhead,
  decodedClip,
  memoryBudgetBytes,
  memoryFailedAt,
  MEMORY_BUDGET_COMPUTER_BYTES,
  MEMORY_BUDGET_HANDHELD_BYTES,
  MEMORY_CLIP_MAX_SEC,
  MEMORY_UNMEASURED_MAX_BYTES,
  decodeSoundAhead,
  memoryMayHold,
  memorySound,
  WHOLE_RECORDING,
  wholeSound,
  type ClipSource,
  type MemorySound,
  type SoundSpan,
} from "./memory-clips"
import { decodeWavFixture, wavFixtureBytes } from "./__fixtures__/wav-recording"
import { getOutputContext, resetOutputContextForTests } from "./output-context"
import { __resetMixerForTests, EDGE_FADE_SEC } from "./mixer"

const MB = 1024 * 1024
/** Each fake clip's decoded size in MB, keyed by its bytes' first value. */
let sizesMb: number[] = []
let decodeFails = false
/** Decoded length of the fake clips, in seconds. */
let decodedSec = 1
let decodes = 0

class FakeCtx {
  state = "running"
  currentTime = 0
  destination = {}
  decodeAudioData(b: ArrayBuffer): Promise<AudioBuffer> {
    decodes++
    if (decodeFails) return Promise.reject(new Error("EncodingError"))
    const mb = sizesMb[new Uint8Array(b)[0]]
    // Mono Float32: one sample is four bytes.
    return Promise.resolve({ length: (mb * MB) / 4, numberOfChannels: 1, duration: decodedSec, sampleRate: 48000 } as AudioBuffer)
  }
}

const clip = (i: number) => () => Promise.resolve(new Uint8Array([i]))
const decode = (key: string, i: number) => decodeClipAhead(key, clip(i), { durationSec: 2 })

beforeEach(() => {
  sizesMb = []
  decodeFails = false
  decodedSec = 1
  decodes = 0
  vi.stubGlobal("AudioContext", function AC(this: unknown) {
    return new FakeCtx()
  } as unknown as typeof AudioContext)
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const key of ["userAgent", "maxTouchPoints"]) delete (navigator as unknown as Record<string, unknown>)[key]
  __resetMemoryClipsForTests()
  __resetMixerForTests()
  resetOutputContextForTests()
})

describe("the decoded-clip cache (AQU-2471)", () => {
  it("counts a clip as length × channels × 4", () => {
    expect(bufferBytes({ length: 48000, numberOfChannels: 2 })).toBe(384000)
  })

  it("keeps 256 MB on a computer and evicts the least recently used past it", async () => {
    expect(memoryBudgetBytes()).toBe(MEMORY_BUDGET_COMPUTER_BYTES)
    sizesMb = [100, 100, 100]
    await decode("a", 0)
    await decode("b", 1)
    // Playing "a" again makes "b" the one least recently used.
    expect(decodedClip("a")).not.toBeNull()
    await decode("c", 2)
    expect(__decodedClipKeysForTests()).toEqual(["a", "c"])
    expect(decodedClip("b")).toBeNull()
  })

  it("keeps 64 MB on an iPad, which reports itself as a Mac", async () => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15" })
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 })
    expect(memoryBudgetBytes()).toBe(MEMORY_BUDGET_HANDHELD_BYTES)
    sizesMb = [20, 20, 20, 20]
    for (const [i, key] of ["a", "b", "c", "d"].entries()) await decode(key, i)
    expect(__decodedClipKeysForTests()).toEqual(["b", "c", "d"])
  })

  it("decodes a clip once, however often it is asked for", async () => {
    sizesMb = [1]
    const load = vi.fn(clip(0))
    await Promise.all([decodeClipAhead("a", load, { durationSec: 2 }), decodeClipAhead("a", load, { durationSec: 2 })])
    await decodeClipAhead("a", load, { durationSec: 2 })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("a clip the browser will not decode is not tried again — it plays on a player", async () => {
    decodeFails = true
    const load = vi.fn(clip(0))
    expect(await decodeClipAhead("a", load, { durationSec: 2 })).toBeNull()
    expect(await decodeClipAhead("a", load, { durationSec: 2 })).toBeNull()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("a clip that would take half the memory, or is too long to hold, is never decoded", async () => {
    sizesMb = [200]
    expect(await decode("a", 0)).toBeNull()
    const load = vi.fn(clip(0))
    expect(await decodeClipAhead("b", load, { durationSec: 600 })).toBeNull()
    expect(load).not.toHaveBeenCalled()
  })
})

// AQU-2471 (review, Nov 9, finding 10): decoding gives the WHOLE file, so the
// file is what is judged — and nothing is decoded only to be thrown away.
describe("what is never decoded, or never kept (review finding 10)", () => {
  it("a recording measured at over a minute is refused before a byte moves", async () => {
    const load = vi.fn(clip(0))
    expect(await decodeClipAhead("a", load, { durationSec: MEMORY_CLIP_MAX_SEC + 1 })).toBeNull()
    expect(load).not.toHaveBeenCalled()
  })

  it("a recording nobody measured is judged by its file: a big one is not decoded", async () => {
    sizesMb = [1]
    const big = vi.fn(() => Promise.resolve(new Uint8Array(MEMORY_UNMEASURED_MAX_BYTES + 1)))
    expect(await decodeClipAhead("big", big, { durationSec: null })).toBeNull()
    expect(decodes).toBe(0)
    // A small one is, and plays from memory.
    const small = vi.fn(() => Promise.resolve(new Uint8Array(64 * 1024)))
    expect(await decodeClipAhead("small", small, { durationSec: null })).not.toBeNull()
    expect(decodes).toBe(1)
  })

  it("an unmeasured recording that turns out longer than a minute is not kept", async () => {
    sizesMb = [40]
    decodedSec = 200
    expect(await decodeClipAhead("a", clip(0), { durationSec: null })).toBeNull()
    expect(__decodedClipKeysForTests()).toEqual([])
    // …and is not decoded a second time.
    expect(await decodeClipAhead("a", clip(0), { durationSec: null })).toBeNull()
    expect(decodes).toBe(1)
  })
})

// AQU-2471 (browser pass, Nov 9): the mixer's peak guard needs a moment of
// running before it passes a sound at full level (mixer.test.ts says why). It
// used to be made with the first clip that played, a tenth of a second before
// that clip's first sample. It is made when the first clip is DECODED, seconds
// ahead of its start, so it is settled and guarding by then.
describe("the mixer is made when the first clip is decoded, ahead of its start (AQU-2471)", () => {
  it("decoding a clip ahead makes the mixer's peak guard", async () => {
    let guards = 0
    const node = () => ({ gain: { value: 1 }, connect() {} })
    vi.stubGlobal("AudioContext", function AC(this: unknown) {
      return Object.assign(new FakeCtx(), {
        createGain: node,
        createDynamicsCompressor: () => {
          guards++
          const p = () => ({ value: 0 })
          return { ...node(), threshold: p(), knee: p(), ratio: p(), attack: p(), release: p() }
        },
      })
    } as unknown as typeof AudioContext)
    sizesMb = [1]
    const pending = decode("a", 0)
    // Before the bytes have even been fetched.
    expect(guards).toBe(1)
    await pending
    expect(guards).toBe(1)
  })
})

// AQU-2471 (review, Nov 9), finding 8: the two tests above restate the wiring.
// These drive the real decode-ahead and memory-voice path against a MODEL of
// the engine's peak guard, built from what the offline render of the real
// mixer measured (headless Chromium, no device):
//   - a guard that has not been fed for ~80 ms opens ON the first sound that
//     reaches it, which then fades in (0.29–0.31 of its level in its first
//     10 ms) — unless its attack is held slow at that moment (the settle
//     window), which lets a sound that starts with the guard through whole;
//   - once fed that long it stays open (a clip 30 s later is clean);
//   - while its attack is held slow it does not hold a loud sound down.
// So these fail if the guard stops being fed from the moment it is made, if
// the mixer stops being made when the first clip is decoded, or if the settle
// window goes.
describe("the first clip from memory finds the peak guard open and guarding (review finding 8)", () => {
  type Scheduled = { value: number; time: number }
  class Param {
    scheduled: Scheduled[] = []
    value: number
    constructor(value: number) { this.value = value }
    setValueAtTime(value: number, time: number) { this.scheduled.push({ value, time }); this.value = value }
    linearRampToValueAtTime() {}
    cancelScheduledValues() {}
    /** The value in force at context time `t`. */
    at(t: number): number {
      let v = this.scheduled.length > 0 ? this.scheduled[0].value : this.value
      for (const s of this.scheduled) if (s.time <= t) v = s.value
      return v
    }
  }
  class ModelNode {
    out: ModelNode[] = []
    connect(to: ModelNode) { this.out.push(to); return to }
    disconnect() { this.out = [] }
  }
  class ModelGain extends ModelNode { gain = new Param(1) }
  class ModelGuard extends ModelNode {
    threshold = new Param(0); knee = new Param(0); ratio = new Param(0); attack = new Param(0.003); release = new Param(0)
    fedSince: number | null = null
    /** How the first real sound came out: its level, and whether the guard was holding loud sound down then. */
    firstSound: { level: number; guarding: boolean } | null = null
    reached(when: number, silent: boolean) {
      if (!silent && this.firstSound == null) {
        const fedFor = this.fedSince == null ? 0 : when - this.fedSince
        const slow = this.attack.at(when) >= 0.5
        this.firstSound = { level: fedFor >= 0.08 || slow ? 1 : 0.31, guarding: !slow }
      }
      if (this.fedSince == null) this.fedSince = when
    }
  }
  class ModelSource extends ModelNode {
    buffer: { silent?: boolean } | null = null
    onended: (() => void) | null = null
    private ctx: ModelCtx
    constructor(ctx: ModelCtx) { super(); this.ctx = ctx }
    start(when = 0) { this.ctx.started(this, when) }
    stop() {}
  }
  class ModelCtx {
    state = "running"
    currentTime = 100
    sampleRate = 48000
    destination = new ModelNode()
    guards: ModelGuard[] = []
    resume() { return Promise.resolve() }
    createGain() { return new ModelGain() }
    createWaveShaper() { return Object.assign(new ModelNode(), { curve: null, oversample: "none" }) }
    createDynamicsCompressor() { const g = new ModelGuard(); this.guards.push(g); return g }
    createBuffer() { return { silent: true } }
    createBufferSource() { return new ModelSource(this) }
    decodeAudioData(): Promise<AudioBuffer> {
      return Promise.resolve({ length: 48000 * 2, numberOfChannels: 1, duration: 2, sampleRate: 48000 } as AudioBuffer)
    }
    /** A source starts at `when`: every guard it reaches hears it from then. */
    started(src: ModelSource, when: number) {
      const seen = new Set<ModelNode>()
      const walk = (n: ModelNode) => {
        if (seen.has(n)) return
        seen.add(n)
        if (n instanceof ModelGuard) n.reached(Math.max(when, this.currentTime), src.buffer?.silent === true)
        for (const o of n.out) walk(o)
      }
      walk(src)
    }
  }
  let model: ModelCtx
  beforeEach(() => {
    vi.stubGlobal("AudioContext", function AC(this: unknown) {
      model = new ModelCtx()
      return model
    } as unknown as typeof AudioContext)
  })

  /** The queue's path: decode ahead now, play it `laterSec` from now. */
  async function decodeThenPlay(laterSec: number): Promise<ModelGuard> {
    const buffer = await decodeClipAhead("a", clip(0), { durationSec: 2 })
    expect(buffer).not.toBeNull()
    model.currentTime += laterSec
    const voice = createMemoryVoice({ sound: wholeSound(buffer!), trackKey: "recording", level: null, atSec: 0, stopAtSec: null, muted: false })
    voice!.play()
    expect(model.guards).toHaveLength(1)
    return model.guards[0]
  }

  it("decoded seconds ahead (Play pressed well before the first short take): full level from its first sample", async () => {
    const guard = await decodeThenPlay(3)
    expect(guard.firstSound).toEqual({ level: 1, guarding: true })
  })

  it("decoded a moment ahead (200 ms): full level, and the guard holds a loud one down", async () => {
    expect((await decodeThenPlay(0.2)).firstSound).toEqual({ level: 1, guarding: true })
  })

  it("a clip that starts with the mixer itself (nothing decoded before it) is at full level too", () => {
    const buffer = { length: 48000, numberOfChannels: 1, duration: 1, sampleRate: 48000 } as AudioBuffer
    getOutputContext()
    const voice = createMemoryVoice({ sound: wholeSound(buffer), trackKey: "recording", level: null, atSec: 0, stopAtSec: null, muted: false })
    voice!.play()
    // Only the settle window carries this one; a loud sound in it is caught by
    // the mixer's hard limit instead (mixer.test.ts).
    expect(model.guards[0].firstSound?.level).toBe(1)
  })
})

// ── AQU-2501 (Sam, Nov 10), stage 1: every take from memory, part by part ───
// A take is stretches of its recording on its own clock: a cut take one per
// piece, a long take one per window. Each part must start on the audio clock
// exactly where the take's clock puts it, from exactly the recording frame it
// plays — so these schedule on a clock the test moves and read the frame back
// out of the decoded fixture (the WAV's samples are their frame numbers).
describe("a take played part by part (AQU-2501, stage 1)", () => {
  class Src {
    static all: Src[] = []
    buffer: (AudioBuffer & { frameAt?: (i: number) => number }) | null = null
    onended: (() => void) | null = null
    started: { when: number; offset: number; duration: number } | null = null
    stopped = false
    constructor() { Src.all.push(this) }
    start(when: number, offset: number, duration: number) { this.started = { when, offset, duration } }
    stop() { this.stopped = true }
    connect() {}
    disconnect() {}
    /** The recording frame it starts on. */
    get frame(): number { return this.buffer!.frameAt!(Math.round(this.started!.offset * 48000)) }
  }
  const param = () => ({ value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} })
  class Ctx {
    state = "running"
    currentTime = 100
    sampleRate = 48000
    destination = {}
    resume() { return Promise.resolve() }
    createGain() { return { gain: param(), connect() {}, disconnect() {} } }
    createBufferSource() { return new Src() }
    createBuffer(channels: number, frames: number, sampleRate: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(frames))
      return { length: frames, numberOfChannels: channels, sampleRate, duration: frames / sampleRate, getChannelData: (ch: number) => data[ch] }
    }
    static decodes = 0
    decodeAudioData(b: ArrayBuffer): Promise<AudioBuffer> {
      Ctx.decodes++
      const wav = decodeWavFixture(b)
      if (wav) return Promise.resolve(wav as unknown as AudioBuffer)
      // Anything else: a fake webm (or m4a) of the length its bytes open
      // with, in seconds, mono; each sample's value is its frame number, so
      // a window made from its 16-bit copy shows which frames it holds.
      const sec = parseFloat(new TextDecoder().decode(b))
      const frames = Math.round(sec * 48000)
      const data = new Float32Array(frames)
      for (let i = 0; i < frames; i++) data[i] = (i % 32768) / 32767
      return Promise.resolve({ length: frames, numberOfChannels: 1, duration: sec, sampleRate: 48000, getChannelData: () => data } as unknown as AudioBuffer)
    }
  }
  let ac: Ctx
  const T = 101 // when the take is told to start
  const started = () => Src.all.filter((s) => s.started && !s.stopped)

  beforeEach(() => {
    Src.all = []
    vi.stubGlobal("AudioContext", function AC(this: unknown) { ac = new Ctx(); return ac } as unknown as typeof AudioContext)
    getOutputContext()
  })

  const voiceOf = (sound: MemorySound, atSec = 0, stopAtSec: number | null = null) =>
    createMemoryVoice({ sound, trackKey: "recording", level: null, atSec, stopAtSec, muted: false })!

  describe("a cut take: its pieces from its recording, each at its place", () => {
    // A 6 s recording cut into three pieces: a 0.5 s gap after the first, and
    // the third dragged 0.3 s over the end of the second.
    const spans: SoundSpan[] = [
      { fromSec: 0, toSec: 1.5, atSec: 0 },
      { fromSec: 2.0, toSec: 3.5, atSec: 2.0 },
      { fromSec: 4.0, toSec: 5.0, atSec: 3.2 },
    ]
    const recording = { length: 6 * 48000, numberOfChannels: 1, duration: 6, sampleRate: 48000 } as AudioBuffer

    it("every piece starts on the audio clock at its place, from its own start in the recording", () => {
      const v = voiceOf(wholeSound(recording, spans))
      v.play(T)
      expect(started().map((s) => s.started)).toEqual([
        { when: T, offset: 0, duration: 1.5 },
        { when: T + 2.0, offset: 2.0, duration: 1.5 },
        { when: T + 3.2, offset: 4.0, duration: 1.0 },
      ])
    })

    it("paused in the gap's piece and resumed, the rest comes in on its places from the new start", () => {
      const v = voiceOf(wholeSound(recording, spans))
      v.play(T)
      ac.currentTime = T + 2.5
      v.pause()
      expect(v.positionSec()).toBeCloseTo(2.5, 9)
      const T2 = 140
      Src.all = []
      v.play(T2)
      const s = started().map((x) => x.started!)
      expect(s[0]).toEqual({ when: T2, offset: expect.closeTo(2.5, 9), duration: expect.closeTo(1.0, 9) })
      expect(s[1]).toEqual({ when: expect.closeTo(T2 + 0.7, 9), offset: 4.0, duration: expect.closeTo(1.0, 9) })
      expect(s).toHaveLength(2)
    })

    it("ends when its last sound does — the piece dragged over the one before it", () => {
      const v = voiceOf(wholeSound(recording, spans))
      const ended = vi.fn()
      v.onended = ended
      v.play(T)
      const [first, second, third] = started()
      ac.currentTime = T + 1.5
      first.onended?.()
      ac.currentTime = T + 3.5
      second.onended?.()
      expect(ended).not.toHaveBeenCalled()
      ac.currentTime = T + 4.2
      third.onended?.()
      expect(ended).toHaveBeenCalledTimes(1)
    })
  })

  describe("a long WAV, a window at a time", () => {
    const SEC = 110
    let asked: [number, number][] = []
    let hold: Promise<void> | null = null
    const source = (): ClipSource => ({
      ext: "wav",
      durationSec: SEC,
      whole: vi.fn(async () => { throw new Error("never read whole") }),
      range: async (a, b) => {
        asked.push([a, b])
        if (hold) await hold
        return wavFixtureBytes("long", SEC, a, b)
      },
    })
    beforeEach(() => {
      asked = []
      hold = null
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    })
    afterEach(() => vi.useRealTimers())
    /** Time on: the audio clock and the timers together. */
    async function run(sec: number) {
      for (let i = 0; i < sec * 100; i++) {
        ac.currentTime += 0.01
        await vi.advanceTimersByTimeAsync(10)
      }
    }

    it("only the windows its first 8 s need are read before it plays, and never the whole file", async () => {
      const src = source()
      expect(await decodeSoundAhead("long", src, WHOLE_RECORDING, 20)).toBe(true)
      expect(src.whole).not.toHaveBeenCalled()
      // The header, then windows 2 (16–24 s) and 3 (24–32 s), each with its edges.
      expect(asked).toHaveLength(3)
      expect(__decodedClipKeysForTests().filter((k) => k.startsWith("long"))).toEqual(["long\u0000w2", "long\u0000w3", "long\u0000cut"])
      expect(memorySound("long", WHOLE_RECORDING, 20)).not.toBeNull()
      expect(memorySound("long", WHOLE_RECORDING, 60)).toBeNull()
    })

    it("each window's part starts on its sample, and the joins are the recording's own next frame", async () => {
      await decodeSoundAhead("long", source(), WHOLE_RECORDING, 20)
      const v = voiceOf(memorySound("long", WHOLE_RECORDING, 20)!, 20, 40)
      v.play(T)
      // Window 2 from 20 s, and window 3 from 24 s exactly 4 s later.
      const [a, b] = started()
      expect(a.started!.when).toBe(T)
      expect(a.frame).toBe(20 * 48000)
      expect(a.started!.duration).toBeCloseTo(4, 9)
      expect(b.started!.when).toBeCloseTo(T + 4, 9)
      expect(b.frame).toBe(24 * 48000)
      // Window 4 is asked for as window 3 starts, 8 s before it is due, and
      // lands in time for its sample.
      await run(1.1)
      ac.currentTime = T + 4
      await vi.advanceTimersByTimeAsync(4000)
      await run(0.1)
      const c = started().find((s) => s.frame === 32 * 48000)!
      expect(c).toBeDefined()
      expect(c.started!.when).toBeCloseTo(T + 12, 9)
      expect(c.started!.duration).toBeCloseTo(8, 9)
    })

    it("a window still on its way at its moment is joined where the take is when it lands (stage 2 will hold for it)", async () => {
      await decodeSoundAhead("long", source(), WHOLE_RECORDING, 20)
      const v = voiceOf(memorySound("long", WHOLE_RECORDING, 20)!, 20, 40)
      let release!: () => void
      hold = new Promise((r) => { release = r })
      v.play(T)
      // At 24 s of the take (T + 4) window 4 is asked for…
      ac.currentTime = T + 4
      await vi.advanceTimersByTimeAsync(5000)
      expect(asked).toHaveLength(4)
      expect(started().some((s) => s.frame === 32 * 48000)).toBe(false)
      // …and is due at T + 12, still on its way at T + 13.
      ac.currentTime = T + 13
      release()
      await run(0.05)
      const late = started().find((s) => s.buffer?.frameAt?.(0) != null && s.frame > 32 * 48000)!
      expect(late.started!.when).toBeGreaterThan(T + 13)
      // Joined where the take is then: as many frames in as the clock has gone.
      expect(late.frame).toBe(Math.round((20 + (late.started!.when - T)) * 48000))
    })

    it("with a listener, a window still on its way at its moment is said once, at that second, and nothing is sounded past it (stage 2 holds there)", async () => {
      await decodeSoundAhead("long", source(), WHOLE_RECORDING, 20)
      const v = voiceOf(memorySound("long", WHOLE_RECORDING, 20)!, 20, 40)
      const starved = vi.fn()
      v.onstarved = starved
      let release!: () => void
      hold = new Promise((r) => { release = r })
      v.play(T)
      // (The audio clock starts at T - 1: time moves on with the timers.)
      await run(5)
      expect(v.needs()).toBe("ready")
      expect(starved).not.toHaveBeenCalled()
      // Its moment (32 s of the take, T + 12) comes with window 4 still out.
      await run(8.05)
      expect(starved).toHaveBeenCalledTimes(1)
      expect(starved).toHaveBeenCalledWith(32)
      // The window before it stops on its last sample; nothing starts after it.
      expect(started().every((s) => s.started!.when + s.started!.duration <= T + 12 + 1e-9)).toBe(true)
      v.pause(T + 12)
      expect(v.positionSec()).toBeCloseTo(32, 9)
      await run(1)
      expect(starved).toHaveBeenCalledTimes(1)
      expect(v.needs()).toBe("loading")
      release()
      await run(0.05)
      expect(v.needs()).toBe("ready")
      // Played again from there, it starts on window 4's first frame.
      Src.all = []
      v.play(T + 20)
      expect(started()[0].started!.when).toBe(T + 20)
      expect(started()[0].frame).toBe(32 * 48000)
    })

    it("paused at a moment still to come, it sounds to that sample and holds the place there; two voices paused there carry on together", async () => {
      await decodeSoundAhead("long", source(), WHOLE_RECORDING, 20)
      const a = voiceOf(memorySound("long", WHOLE_RECORDING, 20)!, 20, 40)
      const b = voiceOf(memorySound("long", WHOLE_RECORDING, 20)!, 22, 40)
      a.play(T)
      b.play(T)
      const at = T + 1.5
      a.pause(at)
      b.pause(at)
      expect(a.positionSec()).toBeCloseTo(21.5, 9)
      expect(b.positionSec()).toBeCloseTo(23.5, 9)
      expect(Src.all.filter((s) => s.started).every((s) => s.stopped)).toBe(true)
      Src.all = []
      a.play(T + 10)
      const sa = started()[0]
      const ofA = started().length
      b.play(T + 10)
      const sb = started()[ofA]
      expect(sa.started!.when).toBe(T + 10)
      expect(sb.started!.when).toBe(T + 10)
      expect(sb.frame - sa.frame).toBe(2 * 48000)
    })

    it("a window whose read failed (or was aborted) leaves nothing behind: it is not \"failed\", and the next ask reads it again (stage 2 review, finding 1)", async () => {
      let down = true
      const reads: number[] = []
      const flaky: ClipSource = {
        ext: "wav",
        durationSec: SEC,
        whole: vi.fn(async () => { throw new Error("never read whole") }),
        range: async (a, b) => {
          reads.push(a)
          if (a > 0 && down) throw new Error("audio fetch failed (500)")
          return wavFixtureBytes("long", SEC, a, b)
        },
      }
      expect(await decodeSoundAhead("long", flaky, WHOLE_RECORDING, 20)).toBe(false)
      expect(memorySound("long", WHOLE_RECORDING, 20)).toBeNull()
      // A failed read says nothing about the file: a hold waits for it by its patience.
      expect(memoryFailedAt("long", WHOLE_RECORDING, 20)).toBe(false)
      expect(memoryMayHold("long", { ext: "wav", durationSec: SEC, ranged: true })).toBe(true)
      // The network is back: the next ask reads it again, and it is there.
      down = false
      const before = reads.length
      expect(await decodeSoundAhead("long", flaky, WHOLE_RECORDING, 20)).toBe(true)
      expect(reads.length).toBeGreaterThan(before)
      expect(memorySound("long", WHOLE_RECORDING, 20)).not.toBeNull()
    })

    it("a window past the end of its file (a file shorter than its header says) is known never to come", async () => {
      const short: ClipSource = {
        ext: "wav",
        durationSec: SEC,
        whole: vi.fn(async () => { throw new Error("never read whole") }),
        range: async (a, b) => (a > 0 ? null : wavFixtureBytes("long", SEC, a, b)),
      }
      expect(await decodeSoundAhead("long", short, WHOLE_RECORDING, 20)).toBe(false)
      expect(memoryFailedAt("long", WHOLE_RECORDING, 20)).toBe(true)
      expect(memoryFailedAt("long", WHOLE_RECORDING, 60)).toBe(false) // not asked for yet
    })

    it("under memory pressure its header goes last: the take stays ready while any of its windows is held, and goes with them", async () => {
      // (Stage 1 review, finding 7): the header was never touched, so it was
      // the first thing evicted, and the take read "not in memory" while its
      // windows were.
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" })
      Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 })
      await decodeSoundAhead("long", source(), WHOLE_RECORDING, 20)
      const v = voiceOf(memorySound("long", WHOLE_RECORDING, 20)!, 20, 40)
      v.play(T)
      const held = () => __decodedClipKeysForTests().filter((k) => k.startsWith("long"))
      // Other takes decoded until the first part of the long one is let go.
      for (let i = 0; held().length === 3 && i < 100; i++) {
        await decodeClipAhead(`other${i}`, async () => new TextEncoder().encode("10"), { durationSec: 10 })
      }
      expect(held()).not.toContain("long\u0000w2")
      expect(held()).toContain("long\u0000cut")
      expect(memorySound("long", WHOLE_RECORDING, 24)).not.toBeNull()
      // …and when the header goes, its windows go with it.
      for (let i = 100; held().length > 0 && i < 200; i++) {
        await decodeClipAhead(`other${i}`, async () => new TextEncoder().encode("10"), { durationSec: 10 })
      }
      expect(held()).toEqual([])
    })
  })

  describe("a long file in a format that cannot be cut", () => {
    // Its length in seconds, then an Opus header that says it is mono.
    const webm = (sec: number): ClipSource => ({ ext: "webm", durationSec: sec, whole: vi.fn(async () => new TextEncoder().encode(`${sec} OpusHead\u0001\u0001`)) })

    it("is decoded whole once and kept as 16-bit: half what its buffer costs", async () => {
      const src = webm(120)
      expect(await decodeSoundAhead("w", src, WHOLE_RECORDING, 30)).toBe(true)
      expect(src.whole).toHaveBeenCalledTimes(1)
      expect(__decodedClipKeysForTests()).toEqual(["w\u0000pcm"])
      const v = voiceOf(memorySound("w", WHOLE_RECORDING, 30)!, 30, 50)
      v.play(T)
      // Its windows are made from the 16-bit copy as they are needed: from 30 s.
      expect(started()[0].started).toEqual({ when: T, offset: expect.closeTo(30 - 24, 9), duration: expect.closeTo(2, 9) })
    })

    it("a long compressed WAV (its header says ADPCM) is decoded whole as 16-bit, not cut by its bytes", async () => {
      // (Stage 1 review, finding 5): read as 30 ms long, its line ended at once.
      const SEC = 90
      const adpcm = (a: number, b: number) => {
        const bytes = wavFixtureBytes("adpcm", SEC, a, b)
        if (bytes && a === 0) new DataView(bytes.buffer, bytes.byteOffset).setUint16(20, 0x11, true)
        return bytes
      }
      const src: ClipSource = { ext: "wav", durationSec: SEC, whole: vi.fn(async () => adpcm(0, Infinity)), range: async (a, b) => adpcm(a, b) }
      expect(await decodeSoundAhead("adpcm", src, WHOLE_RECORDING, 10)).toBe(true)
      expect(src.whole).toHaveBeenCalledTimes(1)
      expect(__decodedClipKeysForTests().filter((k) => k.startsWith("adpcm"))).toEqual(["adpcm\u0000pcm"])
      expect(memorySound("adpcm", WHOLE_RECORDING, 10)?.endSec).toBeCloseTo(SEC, 3)
    })

    it("its windows are its own frames: a window made from the 16-bit copy starts on the frame its second names", async () => {
      // (Stage 1 review, tests): a 16-bit window one frame off went unnoticed.
      await decodeSoundAhead("w", webm(120), WHOLE_RECORDING, 30)
      const v = voiceOf(memorySound("w", WHOLE_RECORDING, 30)!, 30, 50)
      v.play(T)
      await Promise.resolve() // the next window, made as it is wanted
      const [a, b] = started()
      const frameOf = (s: Src) => Math.round(s.buffer!.getChannelData(0)[Math.round(s.started!.offset * 48000)] * 32767)
      expect(frameOf(a)).toBe((30 * 48000) % 32768)
      // The next window (from 32 s) joins on the very next frame.
      expect(b.started!.when).toBeCloseTo(T + 2, 9)
      expect(frameOf(b)).toBe((32 * 48000) % 32768)
      expect(b.buffer!.getChannelData(0)[0]).toBeCloseTo(((32 * 48000) % 32768) / 32767, 6)
    })

    it("only the window it plays and the next are made from the 16-bit copy, so an iPad's budget holds a five-minute take", async () => {
      // (Stage 1 review, finding 3): every window of the rest of the take was
      // made at Play, 82 MB against an iPad's 64.
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" })
      Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 })
      expect(await decodeSoundAhead("m4a", webm(300), WHOLE_RECORDING, 0)).toBe(true)
      const v = voiceOf(memorySound("m4a", WHOLE_RECORDING, 0)!, 0, null)
      v.play(T)
      const windows = __decodedClipKeysForTests().filter((k) => k.startsWith("m4a\u0000w"))
      expect(windows.length).toBeLessThanOrEqual(2)
      expect(started().length).toBeLessThanOrEqual(2)
      // A later window is made as the take comes near it.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      try {
        for (let i = 0; i < 2000; i++) {
          ac.currentTime += 0.01
          await vi.advanceTimersByTimeAsync(10)
        }
      } finally {
        vi.useRealTimers()
      }
      const fromSec = (s: Src) => s.buffer!.getChannelData(0).length && Math.round(s.started!.when - T)
      expect(started().map(fromSec)).toContain(16)
      expect(started().every((s) => s.started!.when <= T + 30)).toBe(true)
    })

    it("a stereo file too big as 16-bit is refused before it is decoded, judged by its own channel count", async () => {
      // (Stage 1 review, finding 3): three minutes of stereo M4A passed a check
      // that assumed mono, was decoded whole (66 MB on an iPad), then refused.
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" })
      Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 })
      const m4a = (sec: number, channels: number): ClipSource => {
        const head = new TextEncoder().encode(`${sec}`.padEnd(16, " "))
        // An AudioSampleEntry: its size and type, 6 reserved, data ref, 8 reserved, then channelcount.
        const entry = new Uint8Array(36)
        entry.set(new TextEncoder().encode("mp4a"), 4)
        entry[25] = channels
        const out = new Uint8Array(head.byteLength + entry.byteLength)
        out.set(head)
        out.set(entry, head.byteLength)
        return { ext: "m4a", durationSec: sec, whole: vi.fn(async () => out) }
      }
      Ctx.decodes = 0
      expect(await decodeSoundAhead("st", m4a(180, 2), WHOLE_RECORDING, 0)).toBe(false)
      expect(Ctx.decodes).toBe(0)
      expect(memoryMayHold("st", { ext: "m4a", durationSec: 180, ranged: false })).toBe(false)
      // The same length in mono fits, and is decoded.
      expect(await decodeSoundAhead("mo", m4a(180, 1), WHOLE_RECORDING, 0)).toBe(true)
      expect(Ctx.decodes).toBe(1)
    })

    it("too long to hold even so: a player plays it, known before a byte moves", () => {
      const threeHours = webm(3 * 3600)
      expect(memoryMayHold("w", { ext: "webm", durationSec: 3 * 3600, ranged: true })).toBe(false)
      void decodeSoundAhead("w", threeHours, WHOLE_RECORDING, 0)
      expect(threeHours.whole).not.toHaveBeenCalled()
    })

    it("a long WAV or MP3 memory can always hold; so it can a short take of any kind", () => {
      expect(memoryMayHold("a", { ext: "wav", durationSec: 3 * 3600, ranged: true })).toBe(true)
      expect(memoryMayHold("b", { ext: "mp3", durationSec: 3 * 3600, ranged: false })).toBe(true)
      expect(memoryMayHold("c", { ext: "webm", durationSec: 12, ranged: true })).toBe(true)
    })
  })
})

// AQU-2501 (stage 2 review, finding 12): a hold and a Pause cut every sound
// mid-waveform, and started it again mid-waveform, with no fade: two clicks
// per hold in music. A voice now fades out at a pause and in at a resume, or
// at a start that joins its take partway, over EDGE_FADE_SEC — and moves no
// start: a start fades in from its own sample, a stop fades out to its own.
describe("a hold and a Pause fade a sound out and in over a few ms, and move no start (AQU-2501, stage 2 review, finding 12)", () => {
  type Ev = { p: number; kind: "set" | "ramp"; value: number; time: number }
  let log: Ev[] = []
  let params = 0
  const param = () => {
    const p = ++params
    return {
      value: 1,
      setValueAtTime(value: number, time: number) { log.push({ p, kind: "set", value, time }) },
      linearRampToValueAtTime(value: number, time: number) { log.push({ p, kind: "ramp", value, time }) },
      cancelScheduledValues() {},
    }
  }
  class Src {
    static all: Src[] = []
    buffer: AudioBuffer | null = null
    onended: (() => void) | null = null
    started: { when: number; offset: number; duration: number } | null = null
    stopAt: number | null = null
    constructor() { Src.all.push(this) }
    start(when: number, offset: number, duration: number) { this.started = { when, offset, duration } }
    stop(when?: number) { if (this.stopAt == null) this.stopAt = when ?? ac.currentTime }
    connect() {}
    disconnect() {}
  }
  class Ctx {
    state = "running"
    currentTime = 100
    sampleRate = 48000
    destination = {}
    resume() { return Promise.resolve() }
    createGain() { return { gain: param(), connect() {}, disconnect() {} } }
    createBufferSource() { return new Src() }
  }
  let ac: Ctx
  const buffer = { length: 10 * 48000, numberOfChannels: 1, duration: 10, sampleRate: 48000 } as AudioBuffer
  const voice = (joins = false) =>
    createMemoryVoice({ sound: wholeSound(buffer), trackKey: "recording", level: null, atSec: 0, stopAtSec: null, muted: false, joins })!
  /** The edge gain's events at `time` (the voice's own level never ramps here: no level). */
  const at = (kind: Ev["kind"], value: number, time: number) => log.some((e) => e.kind === kind && e.value === value && Math.abs(e.time - time) < 1e-9)

  beforeEach(() => {
    log = []
    Src.all = []
    vi.stubGlobal("AudioContext", function AC(this: unknown) { ac = new Ctx(); return ac } as unknown as typeof AudioContext)
    getOutputContext()
  })

  it("a hold on a moment still ahead fades out to that very sample and stops there; where it is held is that sample", () => {
    const v = voice()
    v.play(101)
    expect(Src.all[0].started!.when).toBe(101)
    ac.currentTime = 101.5
    v.pause(102)
    expect(Src.all[0].stopAt).toBe(102)
    expect(at("set", 1, 102 - EDGE_FADE_SEC)).toBe(true)
    expect(at("ramp", 0, 102)).toBe(true)
    expect(v.positionSec()).toBeCloseTo(1, 9)
  })

  it("a Pause now fades out over the next few ms; Play fades in from its own sample, starting where it is told, from where it was paused", () => {
    const v = voice()
    v.play(101)
    ac.currentTime = 102
    v.pause()
    expect(Src.all[0].stopAt).toBeCloseTo(102 + EDGE_FADE_SEC, 9)
    expect(at("ramp", 0, 102 + EDGE_FADE_SEC)).toBe(true)
    expect(v.positionSec()).toBeCloseTo(1, 9)
    v.play(103)
    const again = Src.all[1]
    expect(again.started!.when).toBe(103)
    expect(again.started!.offset).toBeCloseTo(1, 9)
    expect(at("set", 0, 103)).toBe(true)
    expect(at("ramp", 1, 103 + EDGE_FADE_SEC)).toBe(true)
  })

  it("a take's own first sample is never faded; a start partway into it fades in", () => {
    voice().play(101)
    expect(at("set", 1, 101)).toBe(true)
    expect(at("ramp", 1, 101 + EDGE_FADE_SEC)).toBe(false)
    log = []
    voice(true).play(101)
    expect(at("set", 0, 101)).toBe(true)
    expect(at("ramp", 1, 101 + EDGE_FADE_SEC)).toBe(true)
  })

  it("handed to the mixer ahead and paused before its start (a hold at its own moment, stage 2 fix review, finding 4): it never sounds, and plays from its start when played again", () => {
    const v = voice()
    v.play(100.004)
    ac.currentTime = 100.003
    v.pause()
    const first = Src.all[0]
    // Stopped no later than its start: not a sample of it is heard.
    expect(first.stopAt!).toBeLessThanOrEqual(first.started!.when)
    expect(v.positionSec()).toBe(0)
    log = []
    v.play(100.5)
    expect(Src.all[1].started!.offset).toBe(0)
    // From its own first sample, as a start always is: no fade in.
    expect(at("set", 1, 100.5)).toBe(true)
  })

  it("a Pause inside a fade-in ramps down from the level the fade has reached — never a step up to full and a burst (stage 2 fix review, finding 4)", () => {
    const v = voice(true)
    const edge = params // its edge gain is the last one it made
    v.play(101) // fades in over [101, 101 + EDGE_FADE_SEC]
    ac.currentTime = 101.002
    log = []
    v.pause()
    // Fading out from 101.002 + … : the level then is that far into the fade in.
    const from = ac.currentTime
    const reached = (from - 101) / EDGE_FADE_SEC
    const edgeLog = log.filter((e) => e.p === edge)
    expect(edgeLog.some((e) => e.kind === "set" && e.value === 1)).toBe(false)
    expect(edgeLog.some((e) => e.kind === "ramp" && Math.abs(e.value - reached) < 1e-9 && Math.abs(e.time - from) < 1e-9)).toBe(true)
    expect(edgeLog.some((e) => e.kind === "ramp" && e.value === 0 && Math.abs(e.time - (from + EDGE_FADE_SEC)) < 1e-9)).toBe(true)
  })
})
