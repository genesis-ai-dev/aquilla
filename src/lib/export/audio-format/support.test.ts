// AQU-2489 (Sam, Nov 9): the format list as the Export window gets it, with
// whether this browser can write each one.

import { afterEach, describe, it, expect, vi } from "vitest"
import { audioFormatSupport, describeAudioFormats } from "./support"
import { fakeAudioCodecs } from "./__test__/helpers"

const MP3_IDS = [
  "mp3-64-48k-mono",
  "mp3-96-48k-mono",
  "mp3-128-48k-stereo",
  "mp3-192-48k-stereo",
  "mp3-64-44k-mono",
  "mp3-96-44k-mono",
  "mp3-128-44k-stereo",
  "mp3-192-44k-stereo",
]

describe("describeAudioFormats", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("in a browser with an AAC encoder, all eighteen can be written", async () => {
    const list = await describeAudioFormats(fakeAudioCodecs().codecs)
    expect(list.length).toBe(18)
    expect(list.every((f) => f.canWrite && f.cannotWriteReason === undefined)).toBe(true)
    expect(list[8]).toMatchObject({ id: "m4a-48k-mono", name: "M4A (AAC), 48 kHz, mono", extension: "m4a", mimeType: "audio/mp4" })
  })

  it("in one without (Firefox, Linux), the WAVs and the MP3s can and the M4As say why not", async () => {
    const list = await describeAudioFormats(fakeAudioCodecs({ supported: false }).codecs)
    expect(list.filter((f) => f.canWrite).map((f) => f.extension)).toEqual([...Array(8).fill("wav"), ...Array(8).fill("mp3")])
    expect(list.filter((f) => !f.canWrite).map((f) => [f.id, f.cannotWriteReason])).toEqual([
      ["m4a-48k-mono", "no-aac-encoder"],
      ["m4a-48k-stereo", "no-aac-encoder"],
    ])
  })

  it("with no audio encoder at all (Safari before 26, and here in Node), the same, with its own reason", async () => {
    const list = await describeAudioFormats()
    expect(list.filter((f) => f.canWrite).length).toBe(16)
    expect(list[9]).toMatchObject({ id: "m4a-48k-stereo", canWrite: false, cannotWriteReason: "no-audio-encoder" })
  })

  // AQU-2489 (Sam, Nov 9): MP3 is written by the app's own encoder, so it
  // does not depend on the browser's encoders at all; only on WebAssembly.
  it("MP3 can be written wherever WebAssembly runs, whatever encoders the browser has", async () => {
    for (const codecs of [null, fakeAudioCodecs({ supported: false }).codecs, fakeAudioCodecs().codecs]) {
      const list = await describeAudioFormats(codecs)
      expect(list.filter((f) => f.extension === "mp3").map((f) => [f.id, f.canWrite])).toEqual(MP3_IDS.map((id) => [id, true]))
    }
  })

  it("with WebAssembly switched off (Apple's Lockdown Mode), the MP3s say why not", async () => {
    vi.stubGlobal("WebAssembly", undefined)
    const list = await describeAudioFormats(fakeAudioCodecs().codecs)
    expect(list.filter((f) => !f.canWrite).map((f) => [f.id, f.cannotWriteReason])).toEqual(
      MP3_IDS.map((id) => [id, "no-webassembly"]),
    )
    expect(list.filter((f) => f.canWrite).length).toBe(10)
  })

  it("and when the page will not let WebAssembly compile (a security policy), the same", async () => {
    const { CompileError } = WebAssembly
    vi.stubGlobal("WebAssembly", {
      Module: class {
        constructor() {
          throw new CompileError("Refused to compile WebAssembly module because 'wasm-unsafe-eval' is not allowed")
        }
      },
    })
    expect(await audioFormatSupport("mp3-64-48k-mono")).toEqual({ canWrite: false, reason: "no-webassembly" })
  })

  it("one format can be asked about on its own, by id", async () => {
    expect(await audioFormatSupport("wav-24-44k-stereo")).toEqual({ canWrite: true })
    expect(await audioFormatSupport("mp3-128-44k-stereo")).toEqual({ canWrite: true })
    expect(await audioFormatSupport("m4a-48k-mono")).toEqual({ canWrite: false, reason: "no-audio-encoder" })
    expect(await audioFormatSupport("m4a-48k-mono", fakeAudioCodecs().codecs)).toEqual({ canWrite: true })
  })
})
