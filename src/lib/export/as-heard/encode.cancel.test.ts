// AQU-2488 (third review, Nov 10, finding 8): Cancel pressed while an MP3's
// encoder is still loading stops the export at once. `prepareExportFormat`
// waited for the load to finish or fail.

import { afterEach, describe, expect, it, vi } from "vitest"
import { AUDIO_FORMATS } from "@/lib/export/audio-format"
import { prepareExportFormat } from "./encode"
import { exportAsHeard } from "./run"
import { MAIN, fakeAudio, takeId, timedLine, withTake } from "./test-lines"

/** The encoder's load, held until the test lets it go (never, here). */
const load = vi.hoisted(() => ({ held: false, started: 0 }))
vi.mock("@/lib/export/audio-format", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/export/audio-format")>()
  return {
    ...actual,
    prepareAudioFormat: (...args: Parameters<typeof actual.prepareAudioFormat>) => {
      if (!load.held) return actual.prepareAudioFormat(...args)
      load.started += 1
      return new Promise<never>(() => {})
    },
  }
})

const MP3 = AUDIO_FORMATS.find((f) => f.id === "mp3-96-48k-mono")!.format

afterEach(() => {
  load.held = false
  load.started = 0
})

describe("Cancel during the MP3 encoder's load", () => {
  it("stops preparing the format at once, with the cancel's own reason", async () => {
    load.held = true
    const cancel = new AbortController()
    const preparing = prepareExportFormat(MP3, { signal: cancel.signal })
    await Promise.resolve()
    expect(load.started).toBe(1)
    cancel.abort()
    await expect(preparing).rejects.toMatchObject({ name: "AbortError" })
  })

  it("an export cancelled while its encoder loads reads no recording and stops", async () => {
    load.held = true
    const audio = fakeAudio({ [takeId("a", undefined)]: { sec: 1, level: 0.1 } })
    const cancel = new AbortController()
    const exporting = exportAsHeard(
      {
        cells: [withTake(timedLine("a", 1, 2), { ms: 1000 })], timing: "source", tracks: [MAIN], format: MP3,
        io: { projectId: "p1", fetchBytes: audio.fetchBytes, decode: audio.decode, signal: cancel.signal },
      },
      { shape: "clips", as: "encoded" },
    )
    await Promise.resolve()
    cancel.abort()
    await expect(exporting).rejects.toMatchObject({ name: "AbortError" })
    expect(audio.fetched).toEqual([])
  })

  it("a cancel before it starts loads nothing", async () => {
    load.held = true
    const cancel = new AbortController()
    cancel.abort()
    await expect(prepareExportFormat(MP3, { signal: cancel.signal })).rejects.toMatchObject({ name: "AbortError" })
    expect(load.started).toBe(0)
  })
})
