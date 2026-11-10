// AQU-2489 (Sam, Nov 9): the list of formats the Export window can offer.

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it, expect } from "vitest"
import { lameLevelScale } from "./mp3-lame"
import { AUDIO_FORMATS, DEFAULT_AUDIO_FORMAT_ID, audioFileType, audioFormatById, audioFormatName, resolveAudioFormat } from "./formats"

describe("AUDIO_FORMATS", () => {
  it("lists the eight WAVs and the small formats, each with a plain name, an extension and a type", () => {
    expect(AUDIO_FORMATS.map((f) => [f.id, f.name, f.extension, f.mimeType])).toEqual([
      ["wav-16-48k-mono", "WAV, 16-bit, 48 kHz, mono", "wav", "audio/wav"],
      ["wav-16-48k-stereo", "WAV, 16-bit, 48 kHz, stereo", "wav", "audio/wav"],
      ["wav-24-48k-mono", "WAV, 24-bit, 48 kHz, mono", "wav", "audio/wav"],
      ["wav-24-48k-stereo", "WAV, 24-bit, 48 kHz, stereo", "wav", "audio/wav"],
      ["wav-16-44k-mono", "WAV, 16-bit, 44.1 kHz, mono", "wav", "audio/wav"],
      ["wav-16-44k-stereo", "WAV, 16-bit, 44.1 kHz, stereo", "wav", "audio/wav"],
      ["wav-24-44k-mono", "WAV, 24-bit, 44.1 kHz, mono", "wav", "audio/wav"],
      ["wav-24-44k-stereo", "WAV, 24-bit, 44.1 kHz, stereo", "wav", "audio/wav"],
      ["m4a-48k-mono", "M4A (AAC), 48 kHz, mono", "m4a", "audio/mp4"],
      ["m4a-48k-stereo", "M4A (AAC), 48 kHz, stereo", "m4a", "audio/mp4"],
      // AQU-2489 (Sam, Nov 9): MP3, which every browser can write.
      ["mp3-64-48k-mono", "MP3, 64 kbit/s, 48 kHz, mono", "mp3", "audio/mpeg"],
      ["mp3-96-48k-mono", "MP3, 96 kbit/s, 48 kHz, mono", "mp3", "audio/mpeg"],
      ["mp3-128-48k-stereo", "MP3, 128 kbit/s, 48 kHz, stereo", "mp3", "audio/mpeg"],
      ["mp3-192-48k-stereo", "MP3, 192 kbit/s, 48 kHz, stereo", "mp3", "audio/mpeg"],
      ["mp3-64-44k-mono", "MP3, 64 kbit/s, 44.1 kHz, mono", "mp3", "audio/mpeg"],
      ["mp3-96-44k-mono", "MP3, 96 kbit/s, 44.1 kHz, mono", "mp3", "audio/mpeg"],
      ["mp3-128-44k-stereo", "MP3, 128 kbit/s, 44.1 kHz, stereo", "mp3", "audio/mpeg"],
      ["mp3-192-44k-stereo", "MP3, 192 kbit/s, 44.1 kHz, stereo", "mp3", "audio/mpeg"],
    ])
  })

  it("the first entry is what every export has been until now", () => {
    expect(AUDIO_FORMATS[0]!.id).toBe(DEFAULT_AUDIO_FORMAT_ID)
    expect(AUDIO_FORMATS[0]!.format).toEqual({ container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 })
  })

  it("ids are unique and each name is the name of its own format", () => {
    expect(new Set(AUDIO_FORMATS.map((f) => f.id)).size).toBe(AUDIO_FORMATS.length)
    for (const info of AUDIO_FORMATS) expect(audioFormatName(info.format)).toBe(info.name)
  })

  it("a format can be asked for by id or handed over as itself", () => {
    expect(audioFormatById("m4a-48k-mono")?.format).toEqual({
      container: "m4a",
      sampleRate: 48000,
      channels: 1,
      bitrate: 96_000,
    })
    expect(resolveAudioFormat("wav-24-44k-stereo")).toEqual({
      container: "wav",
      bitDepth: 24,
      sampleRate: 44100,
      channels: 2,
    })
    expect(resolveAudioFormat("mp3-128-44k-stereo")).toEqual({
      container: "mp3",
      sampleRate: 44100,
      channels: 2,
      bitrate: 128_000,
    })
    const own = { container: "wav", bitDepth: 16, sampleRate: 48000, channels: 2 } as const
    expect(resolveAudioFormat(own)).toBe(own)
    expect(audioFormatById("mp3")).toBeUndefined()
    expect(() => resolveAudioFormat("mp3")).toThrow(/no format/)
  })
})

// AQU-2489 (review finding 3, Nov 9): the exporters took "not WAV" to mean
// M4A, so an MP3 was saved as ".m4a", typed "audio/mp4" and called "M4A" in
// errors. What a file is called and typed comes from here, for every format.
describe("audioFileType: what a format's file is called and typed", () => {
  it("every format on offer has all four: extension, MIME type, short name, whether a title can be written", () => {
    for (const info of AUDIO_FORMATS) {
      const type = audioFileType(info.format)
      expect(type.extension).toMatch(/^[a-z0-9]+$/)
      expect(type.mimeType).toMatch(/^audio\/[a-z0-9.+-]+$/)
      expect(type.shortName).toMatch(/^[A-Z0-9]+$/)
      expect(typeof type.canWriteTitle).toBe("boolean")
      // The list's own entry says the same, and so does asking by id.
      expect(info).toMatchObject(type)
      expect(audioFileType(info.id)).toEqual(type)
    }
  })

  it("WAV, M4A and MP3 each come out as themselves; only MP3 carries a title", () => {
    expect(audioFileType("wav-24-44k-stereo")).toEqual({ extension: "wav", mimeType: "audio/wav", shortName: "WAV", canWriteTitle: false })
    expect(audioFileType("m4a-48k-mono")).toEqual({ extension: "m4a", mimeType: "audio/mp4", shortName: "M4A", canWriteTitle: false })
    expect(audioFileType("mp3-128-48k-stereo")).toEqual({ extension: "mp3", mimeType: "audio/mpeg", shortName: "MP3", canWriteTitle: true })
    // A format handed over as itself, not from the list, too.
    expect(audioFileType({ container: "mp3", sampleRate: 44100, channels: 1, bitrate: 80_000 }).extension).toBe("mp3")
  })
})

// AQU-2489 (review finding 6, Nov 9): an MP3 is a little quieter than the WAV
// of the same mix (LAME's own headroom, kept on purpose). The Export window
// says so in the MP3 rows' (i), from here.
describe("what the Export window's (i) says about a format", () => {
  const LEVEL = "An MP3 comes out very slightly quieter than the WAV, so it can't clip in a player."
  const dbDown = (kbps: number) => Math.round(-20 * Math.log10(lameLevelScale(kbps)) * 100) / 100

  it("every MP3 row says it is slightly quieter, and gives the exact figure LAME's scale makes", () => {
    for (const info of AUDIO_FORMATS.filter((f) => f.format.container === "mp3")) {
      expect(info.notes).toContain(LEVEL)
      const kbps = (info.format.container === "mp3" ? info.format.bitrate : 0) / 1000
      expect(info.levelDb).toBe(-dbDown(kbps))
    }
  })

  it("the doc comment beside the formats states the same figures", () => {
    const source = readFileSync(join(__dirname, "formats.ts"), "utf8")
    expect(source).toContain(`${dbDown(128).toFixed(2)} dB`)
    expect(source).toContain(`${dbDown(192).toFixed(2)} dB`)
  })

  it("WAV says nothing of the kind, and carries no level figure", () => {
    for (const info of AUDIO_FORMATS.filter((f) => f.format.container === "wav")) {
      expect(info.notes).toEqual([])
      expect(info.levelDb).toBeUndefined()
    }
  })
})

// AQU-2489 (review finding 7, Nov 9): in a player that ignores the LAME tag,
// an MP3 starts a little late against the WAV or the picture. Nothing in the
// file can fix those players; the window says what to export instead.
describe("what the (i) says about lining an MP3 up with picture", () => {
  const SYNC = "In some players an MP3 starts a few hundredths of a second late, so export a mix that has to line up with picture as WAV."

  it("every MP3 row says it, after the level, and points to WAV", () => {
    for (const info of AUDIO_FORMATS.filter((f) => f.format.container === "mp3")) {
      expect(info.notes).toEqual([
        "An MP3 comes out very slightly quieter than the WAV, so it can't clip in a player.",
        SYNC,
      ])
    }
  })

  it("the doc comment beside it says which players and by how much", () => {
    const source = readFileSync(join(__dirname, "formats.ts"), "utf8")
    for (const figure of ["576 samples", "12 ms", "13 ms", "1,105", "2,257", "47 ms", "51 ms"]) expect(source).toContain(figure)
  })
})
