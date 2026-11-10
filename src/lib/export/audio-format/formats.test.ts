// AQU-2489 (Sam, Nov 9): the list of formats the Export window can offer.

import { describe, it, expect } from "vitest"
import { AUDIO_FORMATS, DEFAULT_AUDIO_FORMAT_ID, audioFormatById, audioFormatName, resolveAudioFormat } from "./formats"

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
