// AQU-2489 (Sam, Nov 9, q13 and q22): the formats the Export window offers.
import { describe, expect, it } from "vitest"
import { offeredAudioFormats } from "./AudioFormatOption"
import { normalizeExportMemory } from "@/lib/export/export-dialog-memory"

describe("the Export window's formats", () => {
  it("offers WAV at 16 or 24-bit, 44.1 or 48 kHz, mono or stereo, and MP3 at 64/96 mono and 128/192 stereo, each at 48 or 44.1 kHz; today's WAV first", async () => {
    const ids = (await offeredAudioFormats()).map((f) => f.id)
    expect(ids[0]).toBe("wav-16-48k-mono")
    expect(ids.filter((id) => id.startsWith("wav-")).sort()).toEqual([
      "wav-16-44k-mono", "wav-16-44k-stereo", "wav-16-48k-mono", "wav-16-48k-stereo",
      "wav-24-44k-mono", "wav-24-44k-stereo", "wav-24-48k-mono", "wav-24-48k-stereo",
    ])
    expect(ids.filter((id) => id.startsWith("mp3-")).sort()).toEqual([
      "mp3-128-44k-stereo", "mp3-128-48k-stereo", "mp3-192-44k-stereo", "mp3-192-48k-stereo",
      "mp3-64-44k-mono", "mp3-64-48k-mono", "mp3-96-44k-mono", "mp3-96-48k-mono",
    ])
  })

  it("offers M4A only where this browser can write it (none here: no AAC encoder)", async () => {
    expect((await offeredAudioFormats()).some((f) => f.container === "m4a")).toBe(false)
  })

  it("remembers the chosen format, and falls back to today's WAV for anything else", () => {
    expect(normalizeExportMemory({ audioFormat: "mp3-64-48k-mono" }).audioFormat).toBe("mp3-64-48k-mono")
    expect(normalizeExportMemory({ audioFormat: 7 }).audioFormat).toBe("wav-16-48k-mono")
    expect(normalizeExportMemory({}).audioFormat).toBe("wav-16-48k-mono")
  })
})
