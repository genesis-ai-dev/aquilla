// AQU-2489 (Sam, Nov 9): the MP3 encoder (LAME, under the LGPL) is not loaded
// until someone exports an MP3: not by importing this module, not by listing
// the formats, not by writing a WAV or an M4A. And a failed load (offline) is
// a clean refusal with nothing written, not remembered, so the next try works.
//
// AQU-2489 (review finding 10, Nov 9): "loaded" is one fetch of the encoder's
// WebAssembly file. The package's own JavaScript is never imported at all, so
// there is no module a browser could keep as failed: a retry is a new fetch.
//
// Its own file on purpose: the test runner gives each file a fresh set of
// modules, so nothing loaded by another test file can hide a load here. The
// stand-in only counts whether anything asks for the package's JavaScript.

import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { fakeAudioCodecs, lameFromDisk, memorySink, noise, parseMp3 } from "./__test__/helpers"

const loads = vi.hoisted(() => ({ wrapper: 0 }))
vi.mock("wasm-media-encoders", async (importOriginal) => {
  loads.wrapper += 1
  return importOriginal()
})

// Imported after the mock is in place, the way the app imports it.
const { describeAudioFormats, openAudioEncoder } = await import("./index")

const lame = lameFromDisk()
const wasmFetches = () => lame.fetched.filter((url) => url.endsWith("/mp3.wasm")).length
beforeEach(() => {
  vi.stubGlobal("fetch", lame.fetch)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe("the MP3 encoder is loaded only when an MP3 is exported", () => {
  it("importing the module, listing the formats and writing a WAV and an M4A load nothing of it", async () => {
    const list = await describeAudioFormats(fakeAudioCodecs().codecs)
    expect(list.filter((f) => f.extension === "mp3" && f.canWrite).length).toBe(8)

    const wav = await openAudioEncoder("wav-16-48k-mono", memorySink())
    await wav.write([noise(4800)])
    await wav.close()
    const m4a = await openAudioEncoder("m4a-48k-mono", memorySink(), { codecs: fakeAudioCodecs().codecs })
    await m4a.write([noise(4800)])
    await m4a.close()

    expect(loads.wrapper).toBe(0)
    expect(lame.fetched).toEqual([])
  })

  it("offline the first time: 'encode-failed' with the reason, and nothing written", async () => {
    lame.fail = true
    const sink = memorySink()
    const refused = await openAudioEncoder("mp3-64-48k-mono", sink).catch((e: unknown) => e)
    expect(refused).toMatchObject({ name: "AudioFormatError", code: "encode-failed" })
    expect((refused as Error).message).toMatch(/could not be loaded: Failed to fetch/)
    expect((refused as Error).cause).toBeInstanceOf(TypeError)
    expect(sink.bytes().length).toBe(0)
    // The encoder's file was asked for once; the package's JavaScript never.
    expect(loads.wrapper).toBe(0)
    expect(wasmFetches()).toBe(1)
    lame.fail = false
  })

  it("the next MP3 tries again (a failed load is not kept), and later ones reuse what was loaded", async () => {
    const first = memorySink()
    const file = await openAudioEncoder("mp3-128-44k-stereo", first)
    await file.write([noise(9600)])
    await file.close()
    expect(parseMp3(first.bytes()).info).toMatchObject({ tag: "Xing", flags: 15 })
    expect(wasmFetches()).toBe(2)

    const second = await openAudioEncoder("mp3-64-48k-mono", memorySink())
    await second.write([noise(4800)])
    await second.close()
    // Fetched and compiled once a page; the package's JavaScript never loaded.
    expect(wasmFetches()).toBe(2)
    expect(loads.wrapper).toBe(0)
  })
})
