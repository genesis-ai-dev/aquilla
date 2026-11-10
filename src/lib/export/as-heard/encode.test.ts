// AQU-2488 / AQU-2489 (second review, Nov 9; sam/export-formats merged): an
// exported file is named, typed and titled by the format module's own
// description of its format (`audioFileType`), so an MP3 is `.mp3`, typed
// `audio/mpeg`; and "can this format be written here and now?" is asked
// before any recording is read (`prepareExportFormat`).

import { afterEach, describe, expect, it, vi } from "vitest"
import { AUDIO_FORMATS, audioFileType } from "@/lib/export/audio-format"
import { lameFromDisk } from "@/lib/export/audio-format/__test__/helpers"
import { prepareExportFormat } from "./encode"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("an exported file's extension and type come from the format module", () => {
  it("every format it describes, by its own extension and type, with its short name for messages", () => {
    expect(new Set(AUDIO_FORMATS.map((f) => f.extension))).toEqual(new Set(["wav", "m4a", "mp3"]))
    for (const info of AUDIO_FORMATS) {
      const type = audioFileType(info.format)
      expect([type.extension, type.mimeType, type.shortName]).toEqual([info.extension, info.mimeType, info.shortName])
      expect(audioFileType(info.id)).toEqual(type)
    }
    expect(audioFileType("mp3-96-48k-mono")).toMatchObject({ extension: "mp3", mimeType: "audio/mpeg", shortName: "MP3", canWriteTitle: true })
    expect(audioFileType("m4a-48k-mono")).toMatchObject({ extension: "m4a", mimeType: "audio/mp4", shortName: "M4A" })
    expect(audioFileType("wav-16-48k-mono")).toMatchObject({ extension: "wav", mimeType: "audio/wav", shortName: "WAV" })
  })
})

describe("a format that cannot be written here and now is refused before anything is read", () => {
  it("an M4A where the browser has no encoder: cannot-write, with its short name and reason", async () => {
    await expect(prepareExportFormat(AUDIO_FORMATS.find((f) => f.id === "m4a-48k-mono")!.format, { codecs: null })).rejects.toMatchObject({
      code: "cannot-write", shortName: "M4A", reason: "no-audio-encoder",
    })
  })

  it("an MP3 whose encoder cannot be loaded (offline): cannot-load, with the module's own sentence", async () => {
    const lame = lameFromDisk()
    lame.fail = true
    vi.stubGlobal("fetch", lame.fetch)
    await expect(prepareExportFormat(AUDIO_FORMATS.find((f) => f.id === "mp3-96-48k-mono")!.format)).rejects.toMatchObject({
      code: "cannot-load", shortName: "MP3", reason: "encoder-unavailable",
      message: "MP3 needs a file this app couldn't load. Check your connection and try again.",
    })
    // Back online: the next try really loads it.
    lame.fail = false
    await expect(prepareExportFormat(AUDIO_FORMATS.find((f) => f.id === "mp3-96-48k-mono")!.format)).resolves.toBeUndefined()
  })
})
