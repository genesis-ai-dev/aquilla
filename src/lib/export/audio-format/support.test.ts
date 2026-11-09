// AQU-2489 (Sam, Nov 9): the format list as the Export window gets it, with
// whether this browser can write each one.

import { describe, it, expect } from "vitest"
import { audioFormatSupport, describeAudioFormats } from "./support"
import { fakeAudioCodecs } from "./__test__/helpers"

describe("describeAudioFormats", () => {
  it("in a browser with an AAC encoder, all ten can be written", async () => {
    const list = await describeAudioFormats(fakeAudioCodecs().codecs)
    expect(list.length).toBe(10)
    expect(list.every((f) => f.canWrite && f.cannotWriteReason === undefined)).toBe(true)
    expect(list[8]).toMatchObject({ id: "m4a-48k-mono", name: "M4A (AAC), 48 kHz, mono", extension: "m4a", mimeType: "audio/mp4" })
  })

  it("in one without (Firefox, Linux), the WAVs can and the M4As say why not", async () => {
    const list = await describeAudioFormats(fakeAudioCodecs({ supported: false }).codecs)
    expect(list.filter((f) => f.canWrite).map((f) => f.extension)).toEqual(Array(8).fill("wav"))
    expect(list.filter((f) => !f.canWrite).map((f) => [f.id, f.cannotWriteReason])).toEqual([
      ["m4a-48k-mono", "no-aac-encoder"],
      ["m4a-48k-stereo", "no-aac-encoder"],
    ])
  })

  it("with no audio encoder at all (Safari before 26, and here in Node), the same, with its own reason", async () => {
    const list = await describeAudioFormats()
    expect(list.filter((f) => f.canWrite).length).toBe(8)
    expect(list[9]).toMatchObject({ id: "m4a-48k-stereo", canWrite: false, cannotWriteReason: "no-audio-encoder" })
  })

  it("one format can be asked about on its own, by id", async () => {
    expect(await audioFormatSupport("wav-24-44k-stereo")).toEqual({ canWrite: true })
    expect(await audioFormatSupport("m4a-48k-mono")).toEqual({ canWrite: false, reason: "no-audio-encoder" })
    expect(await audioFormatSupport("m4a-48k-mono", fakeAudioCodecs().codecs)).toEqual({ canWrite: true })
  })
})
