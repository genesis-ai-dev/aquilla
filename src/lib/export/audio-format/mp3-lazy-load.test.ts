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
const { cannotWriteMessage, describeAudioFormats, openAudioEncoder, prepareAudioFormat } = await import("./index")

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

  // AQU-2489 (review finding 4, Nov 9): the exporters ask this BEFORE they
  // read any recording, so an export that cannot be made is refused at once,
  // not after working through every recording.
  it("asked first, 'can this be written right now?' answers WAV and M4A at once, without the encoder", async () => {
    expect(await prepareAudioFormat("wav-24-48k-stereo")).toEqual({ canWrite: true })
    expect(await prepareAudioFormat("m4a-48k-mono", fakeAudioCodecs().codecs)).toEqual({ canWrite: true })
    expect(await prepareAudioFormat("m4a-48k-mono", null)).toEqual({ canWrite: false, reason: "no-audio-encoder" })
    expect(lame.fetched).toEqual([])
  })

  it("for MP3 it loads the encoder; offline the first time, the answer is its own reason, and asking again really tries again", async () => {
    lame.fail = true
    expect(await prepareAudioFormat("mp3-64-48k-mono")).toEqual({ canWrite: false, reason: "encoder-unavailable" })
    expect(cannotWriteMessage("encoder-unavailable")).toBe("MP3 needs a file this app couldn't load. Check your connection and try again.")
    expect(wasmFetches()).toBe(1)
    // A failed load is not remembered: asked again, it tries again.
    expect(await prepareAudioFormat("mp3-64-48k-mono")).toEqual({ canWrite: false, reason: "encoder-unavailable" })
    expect(wasmFetches()).toBe(2)
    lame.fail = false
  })

  it("opened offline without asking first: 'cannot-load' with the plain sentence, not 'the encoder stopped part-way', and nothing written", async () => {
    lame.fail = true
    const sink = memorySink()
    const refused = await openAudioEncoder("mp3-64-48k-mono", sink).catch((e: unknown) => e)
    expect(refused).toMatchObject({ name: "AudioFormatError", code: "cannot-load" })
    expect((refused as Error).message).toBe(cannotWriteMessage("encoder-unavailable"))
    expect((refused as Error).cause).toBeInstanceOf(TypeError)
    expect(sink.bytes().length).toBe(0)
    // The encoder's file was asked for again; the package's JavaScript never.
    expect(loads.wrapper).toBe(0)
    expect(wasmFetches()).toBe(3)
    lame.fail = false
  })

  it("back online, asking again loads it; the export then opens without fetching anything more", async () => {
    expect(await prepareAudioFormat("mp3-128-44k-stereo")).toEqual({ canWrite: true })
    expect(wasmFetches()).toBe(4)
    const first = memorySink()
    const file = await openAudioEncoder("mp3-128-44k-stereo", first)
    await file.write([noise(9600)])
    await file.close()
    expect(parseMp3(first.bytes()).info).toMatchObject({ tag: "Info", flags: 15 })

    const second = await openAudioEncoder("mp3-64-48k-mono", memorySink())
    await second.write([noise(4800)])
    await second.close()
    // Fetched and compiled once a page; the package's JavaScript never loaded.
    expect(wasmFetches()).toBe(4)
    expect(loads.wrapper).toBe(0)
    // And it keeps working offline from here: the encoder is in hand.
    lame.fail = true
    expect(await prepareAudioFormat("mp3-64-48k-mono")).toEqual({ canWrite: true })
    lame.fail = false
  })
})
