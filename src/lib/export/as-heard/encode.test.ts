// AQU-2488 / AQU-2489 (second review, Nov 9): an exported file is named and
// typed by the format module's own description of its format, so a format
// that arrives later (MP3, from sam/export-formats) is named `.mp3` and typed
// `audio/mpeg` with nothing changed here.

import { describe, expect, it, vi } from "vitest"
import { AUDIO_FORMATS } from "@/lib/export/audio-format"
import { audioFileType, prepareExportFormat } from "./encode"

// The format module as sam/export-formats (91c5a3aee) describes it: every
// format of today's list, and an MP3 among them — its entry as written there.
vi.mock("@/lib/export/audio-format/formats", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/export/audio-format/formats")>()
  const mp3 = {
    id: "mp3-128-48k-mono",
    format: { container: "mp3", sampleRate: 48000, channels: 1, bitrate: 128_000 },
    name: "MP3, 128 kbit/s, 48 kHz, mono",
    extension: "mp3",
    mimeType: "audio/mpeg",
  }
  return { ...real, AUDIO_FORMATS: [...real.AUDIO_FORMATS, mp3] }
})

describe("an exported file's extension and type come from the format module", () => {
  it("every format it describes, by its own extension and type, with its short name for messages", () => {
    expect(AUDIO_FORMATS.map((f) => f.extension)).toContain("mp3")
    for (const info of AUDIO_FORMATS) {
      const type = audioFileType(info.format)
      // The shape of the format module's `audioFileType` on sam/export-formats.
      expect(Object.keys(type).sort()).toEqual(["canWriteTitle", "extension", "mimeType", "shortName"])
      expect([type.extension, type.mimeType]).toEqual([info.extension, info.mimeType])
    }
    // (By the format itself: the MP3 here is only in the list, not in the
    // module's own lookup by id.)
    const mp3 = AUDIO_FORMATS.find((f) => (f.extension as string) === "mp3")!
    expect(audioFileType(mp3.format)).toMatchObject({ extension: "mp3", mimeType: "audio/mpeg", shortName: "MP3" })
    expect(audioFileType("m4a-48k-mono")).toMatchObject({ extension: "m4a", mimeType: "audio/mp4", shortName: "M4A" })
    expect(audioFileType("wav-16-48k-mono")).toMatchObject({ extension: "wav", mimeType: "audio/wav", shortName: "WAV" })
  })

  it("a format this browser cannot write is refused with its short name, for the Export window's message", async () => {
    await expect(prepareExportFormat(AUDIO_FORMATS.find((f) => f.id === "m4a-48k-mono")!.format, { codecs: null })).rejects.toMatchObject({
      code: "cannot-write", shortName: "M4A",
    })
  })
})
