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
  decodeClipAhead,
  decodedClip,
  memoryBudgetBytes,
  MEMORY_BUDGET_COMPUTER_BYTES,
  MEMORY_BUDGET_HANDHELD_BYTES,
  MEMORY_CLIP_MAX_SEC,
  MEMORY_UNMEASURED_MAX_BYTES,
} from "./memory-clips"
import { resetOutputContextForTests } from "./output-context"
import { __resetMixerForTests } from "./mixer"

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
