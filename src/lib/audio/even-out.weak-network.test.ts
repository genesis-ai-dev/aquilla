// AQU-2835: Even out on a slow hotspot and on an iPad — a stall-limited
// download apart from the decode limit, the next take downloading meanwhile,
// a "too slow" count, and trims of long recordings read by byte range.
import { describe, expect, it, vi } from "vitest"
import { evenOutTakes, makeTakeMeasurer, type EvenOutHost, type TakeMeasurerDeps } from "./even-out"
import { measureLoudness } from "./loudness"
import { TARGET_RATE } from "./decode-mono"
import { RequestTimeoutError } from "@/lib/sync/fetch-timeout"
import { ranToastText, tooSlowToastText } from "./even-out-toasts"
import type { TakeRange } from "./take-bytes"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { TFunction } from "@/lib/i18n/I18nProvider"

const tone = (seconds: number, amp = 0.1) => Float32Array.from({ length: Math.round(seconds * TARGET_RATE) }, (_, i) => amp * Math.sin((2 * Math.PI * 1000 * i) / TARGET_RATE))
const meter: TakeMeasurerDeps["meter"] = async (pcm, rate) => measureLoudness([pcm], rate)
const a = (url: string, extra: Partial<CodexCellAttachment> = {}) => ({ url, type: "audio", durationMs: 2000, ...extra }) as CodexCellAttachment

function hostOver(store: Record<string, CodexCellAttachment>, measure: ReturnType<typeof makeTakeMeasurer>): EvenOutHost {
  return {
    readTake: (_c, id) => store[id] ?? null,
    applyEven: async (_c, id, target) => {
      store[id] = { ...store[id]!, evenTargetLufs: target }
    },
    newMeasurer: () => measure,
    measure: async () => null,
  }
}

describe("the download and the decode have separate limits", () => {
  it("a slow download that keeps coming is not cut off by the decode limit", async () => {
    vi.useFakeTimers()
    try {
      const measure = makeTakeMeasurer({
        fetchBytes: () => new Promise((resolve) => setTimeout(() => resolve(new Uint8Array([1])), 5_000)),
        decode: async () => tone(2), emit: async () => {}, meter,
        decodeTimeoutMs: 1_000,
      })
      const p = measure("c1", "a", a("frontier-audio://slow.wav"))
      await vi.advanceTimersByTimeAsync(5_100)
      expect(await p).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("a decode or meter past its limit is stopped", async () => {
    vi.useFakeTimers()
    try {
      const measure = makeTakeMeasurer({
        fetchBytes: async () => new Uint8Array([1]),
        decode: () => new Promise(() => {}), emit: async () => {}, meter,
        decodeTimeoutMs: 1_000,
      })
      const p = measure("c1", "a", a("frontier-audio://stuck.wav"))
      await vi.advanceTimersByTimeAsync(1_001)
      expect(await p).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("the next take downloads while this one is measured", () => {
  function setup(prefetch: boolean) {
    const order: string[] = []
    let releaseMeter: () => void = () => {}
    const meterGate = new Promise<void>((r) => { releaseMeter = r })
    let metered = 0
    const measure = makeTakeMeasurer({
      fetchBytes: async (att) => {
        order.push(`fetch ${att.url.slice(-6)}`)
        return new Uint8Array([1])
      },
      decode: async () => tone(2),
      emit: async () => {},
      meter: async (pcm, rate) => {
        metered++
        if (metered === 1) await meterGate
        return measureLoudness([pcm], rate)
      },
      prefetch,
    })
    const store = { a: a("frontier-audio://A1.wav"), b: a("frontier-audio://B1.wav") }
    return { order, releaseMeter, run: () => evenOutTakes(hostOver(store, measure), [{ cellId: "c", audioId: "a" }, { cellId: "c", audioId: "b" }]) }
  }

  it("B's download starts before A's meter ends", async () => {
    const s = setup(true)
    const done = s.run()
    await vi.waitFor(() => expect(s.order).toEqual(["fetch A1.wav", "fetch B1.wav"]))
    s.releaseMeter()
    expect((await done).evened).toBe(2)
    expect(s.order).toHaveLength(2)
  })

  it("FALLBACK (phones and iPads): one at a time", async () => {
    const s = setup(false)
    const done = s.run()
    await new Promise((r) => setTimeout(r, 20))
    expect(s.order).toEqual(["fetch A1.wav"])
    s.releaseMeter()
    expect((await done).evened).toBe(2)
    expect(s.order).toEqual(["fetch A1.wav", "fetch B1.wav"])
  })
})

describe("a connection too slow to measure", () => {
  it("is counted, and the toast says so plainly", async () => {
    const measure = makeTakeMeasurer({
      fetchBytes: async (att) => {
        if (att.url.endsWith("slow.wav")) throw new RequestTimeoutError("stall", 20_000)
        return new Uint8Array([1])
      },
      decode: async () => tone(2), emit: async () => {}, meter,
    })
    const store = { a: a("frontier-audio://slow.wav"), b: a("frontier-audio://ok.wav") }
    const r = await evenOutTakes(hostOver(store, measure), [{ cellId: "c", audioId: "a" }, { cellId: "c", audioId: "b" }])
    expect(r).toMatchObject({ evened: 1, unmeasured: 1, tooSlow: 1 })
    const t = ((key: string, p?: { count?: number }) => `${key}:${p?.count ?? ""}`) as unknown as TFunction
    expect(tooSlowToastText(r, t)).toBe("editor.evenOut.tooSlow:1")
    expect(ranToastText(r, t)).toContain("editor.evenOut.tooSlow:1")
  })

  it("a take that couldn't be decoded is not blamed on the connection", async () => {
    const measure = makeTakeMeasurer({ fetchBytes: async () => new Uint8Array([1]), decode: async () => { throw new Error("bad audio") }, emit: async () => {}, meter })
    const r = await evenOutTakes(hostOver({ a: a("frontier-audio://bad.wav") }, measure), [{ cellId: "c", audioId: "a" }])
    expect(r.unmeasured).toBe(1)
    expect(r.tooSlow ?? 0).toBe(0)
  })
})

// A constant-bitrate MP3 "file": MPEG-1 Layer III, 128 kbps, 48 kHz, mono,
// so a 384-byte frame every 24 ms, 16 000 bytes a second, an hour long
// (57.6 MB). Only the frame headers matter here.
const FRAME = 384
const BPS = 16_000
const HOUR_MS = 3_600_000
const TOTAL = (HOUR_MS / 1000) * BPS
function mp3Bytes(start: number, end: number): Uint8Array {
  const out = new Uint8Array(end - start)
  for (let i = 0; i < out.length; i++) {
    const k = (start + i) % FRAME
    out[i] = k === 0 ? 0xff : k === 1 ? 0xfb : k === 2 ? 0x94 : k === 3 ? 0xc4 : 0
  }
  return out
}

describe("a trim of a long recording reads just its section", () => {
  function deps(over: Partial<TakeMeasurerDeps> = {}) {
    const ranges: Array<[number, number]> = []
    const fetchBytes = vi.fn(async () => new Uint8Array(8))
    const decodeWindow = vi.fn(async (_b: Uint8Array, s: number, e: number) => tone(e - s))
    const fetchRange = vi.fn(async (_att: CodexCellAttachment, _w: unknown, start: number, end: number): Promise<TakeRange> => {
      ranges.push([start, end])
      return { bytes: mp3Bytes(start, Math.min(end, TOTAL)), start, total: TOTAL, whole: false }
    })
    const measure = makeTakeMeasurer({ fetchBytes, fetchRange, decode: async () => tone(1), decodeWindow, emit: async () => {}, meter, ...over })
    return { measure, fetchBytes, fetchRange, decodeWindow, ranges }
  }
  const sermonLine = (extra: Partial<CodexCellAttachment> = {}) =>
    ({ url: "frontier-audio://sermon.mp3", type: "audio", durationMs: HOUR_MS, trimStartMs: 1_800_000, trimEndMs: 1_805_000, loudnessLufs: -20, truePeakDb: -3, ...extra }) as CodexCellAttachment

  it("an MP3's section comes by Range: a few seconds of bytes, never the hour", async () => {
    const d = deps()
    const r = await d.measure("c", "line", sermonLine(), undefined, { last: true })
    expect(r).not.toBeNull()
    expect(d.fetchBytes).not.toHaveBeenCalled()
    const [, [start, end]] = d.ranges as [[number, number], [number, number]]
    // 5 s plus a second each side.
    expect(end - start).toBeLessThanOrEqual(7 * BPS + 1)
    expect(start).toBeGreaterThanOrEqual(1_799 * BPS - 1)
    // The window is placed where the range's first frame sits in time.
    const [, s, e] = d.decodeWindow.mock.calls[0]!
    expect(s).toBeGreaterThan(0.9)
    expect(s).toBeLessThan(1.1)
    expect(e - s).toBeCloseTo(5, 3)
  })

  it("FALLBACK: a big recording that isn't an MP3 keeps its old reading (its ≈ stays)", async () => {
    const d = deps({
      fetchRange: async (_att, _w, start, end) => ({ bytes: new Uint8Array(end - start), start, total: TOTAL, whole: false }),
    })
    const r = await d.measure("c", "line", sermonLine({ url: "frontier-audio://sermon.wav" }), undefined, { last: true })
    expect(r).toBeNull()
    expect(d.fetchBytes).not.toHaveBeenCalled()
  })

  it("FALLBACK: when the server ignores Range (200), the whole recording it sent is used", async () => {
    const decode = vi.fn(async () => tone(10))
    const d = deps({
      decode,
      fetchRange: async () => ({ bytes: new Uint8Array(8), start: 0, total: 8, whole: true }),
    })
    const r = await d.measure("c", "line", sermonLine({ durationMs: 10_000, trimStartMs: 2_000, trimEndMs: 4_000 }), undefined, { last: true })
    expect(r).not.toBeNull()
    expect(d.fetchBytes).not.toHaveBeenCalled()
    expect(decode).toHaveBeenCalledOnce()
  })

  it("a small recording is downloaded whole, as before", async () => {
    const d = deps({ fetchRange: async () => ({ bytes: new Uint8Array(10), start: 0, total: 2_000_000, whole: false }) })
    await d.measure("c", "line", sermonLine({ durationMs: 60_000, trimStartMs: 1_000, trimEndMs: 3_000 }), undefined, { last: true })
    expect(d.fetchBytes).toHaveBeenCalledOnce()
  })

  it("when more sections of the recording follow in the run, it is downloaded once, whole", async () => {
    const d = deps()
    await d.measure("c", "line", sermonLine(), undefined, { last: false })
    expect(d.fetchRange).not.toHaveBeenCalled()
    expect(d.fetchBytes).toHaveBeenCalledOnce()
  })
})
