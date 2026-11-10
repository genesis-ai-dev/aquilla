// AQU-2488 / AQU-2489 (second review, Nov 9): an exported file is named and
// typed by the format module's own description of its format, so a format
// that arrives later (MP3, from sam/export-formats) is named `.mp3` and typed
// `audio/mpeg` with nothing changed here.

import { describe, expect, it, vi } from "vitest"
import { AUDIO_FORMATS } from "@/lib/export/audio-format"
import { extensionOf, mimeOf } from "./encode"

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
  it("every format it describes, by its own extension and type", () => {
    expect(AUDIO_FORMATS.map((f) => f.extension)).toContain("mp3")
    for (const info of AUDIO_FORMATS) {
      expect([extensionOf(info.format), mimeOf(info.format)]).toEqual([info.extension, info.mimeType])
    }
  })
})
