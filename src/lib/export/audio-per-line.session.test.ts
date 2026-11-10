// AQU-2502 (Sam, Nov 9): SESSION FILES FOR STUDIOS, through the export a
// person presses (By line, the Clips export). A studio that receives the
// Clips zip gets a folder of audio and a list, and has to place every file by
// hand; with the tick on, the zip also holds a REAPER project, the XML
// Premiere and DaVinci Resolve open, and Audacity labels, each placing every
// take on its track at the time it plays in Aquilla.
//
// The first case is the promise to everyone who leaves the tick off: their
// zip is byte for byte what it was before session files existed. Its hash was
// taken from the code at 04bfd7274, before any of this was written.

import { createHash } from "node:crypto"
import JSZip from "jszip"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { CellData } from "@/hooks/useCells"
import { exportAudioPerLine, type ExportPerLineArgs } from "./audio-per-line"
import { MAIN, VOICE2, fakeAudio, takeId, timedLine, withCutTake, withTake } from "./as-heard/test-lines"

/** A small episode that touches every branch of the Clips writer: two tracks
 *  (so one folder each), a cut take, a take copied as saved, a take with its
 *  own volume and fades, a trimmed take, Arabic names, and two lines voiced
 *  together on one recording. */
function episode(): Pick<ExportPerLineArgs, "cells" | "tracks" | "resolveName" | "fetchBytes" | "decode"> {
  const names: Record<string, string> = { c1: "موسى", c2: "JESUS", c3: "JESUS", c4: "PETER & \"ROCK\"", c5: "CROWD", c6: "CROWD" }
  const together = { url: "frontier-audio://together-1700000000.webm", type: "audio" as const, durationMs: 2000 }
  const cells: CellData[] = [
    withTake(timedLine("c1", 1, 3, { context: "JHN 6:5" }), { ms: 2000 }),
    withCutTake(timedLine("c2", 4, 8), 4000, [{ trimStartMs: 0, trimEndMs: 1500 }, { trimStartMs: 2000, trimEndMs: 4000, offsetMs: 2000 }]),
    withTake(timedLine("c3", 9, 11), { ms: 2000, gainDb: 3, fadeInMs: 100, fadeOutMs: 200 }),
    withTake(withTake(timedLine("c4", 12, 14), { ms: 2000, trimStartMs: 500 }), { ms: 1500, slot: VOICE2.slot }),
    timedLine("c5", 15, 16, { selectedAudioId: "together", attachments: { together } } as Partial<CellData>),
    timedLine("c6", 16, 17, { selectedAudioId: "together", attachments: { together } } as Partial<CellData>),
  ]
  const audio = fakeAudio({
    [takeId("c1", undefined)]: { sec: 2, level: 0.1 },
    [takeId("c2", undefined, "p1")]: { sec: 4, level: [0.1, 0.2, 0.3, 0.4] },
    [takeId("c3", undefined)]: { sec: 2, level: 0.2 },
    [takeId("c4", undefined)]: { sec: 2, level: 0.3 },
    [takeId("c4", VOICE2.slot)]: { sec: 1.5, level: 0.4 },
    "together-1700000000.webm": { sec: 2, level: 0.5 },
  })
  return { cells, tracks: [MAIN, VOICE2], resolveName: (cell) => names[cell.id] ?? null, fetchBytes: audio.fetchBytes, decode: audio.decode }
}

const base = { settings: undefined, projectId: "p1", langCode: "ar", fileBase: "MAT", timing: "source" as const }

async function sha256(blob: Blob): Promise<string> {
  return createHash("sha256").update(new Uint8Array(await blob.arrayBuffer())).digest("hex")
}

beforeEach(() => {
  // The zip stamps every entry with the time it was made.
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(2026, 10, 9, 12, 0, 0))
})
afterEach(() => vi.useRealTimers())

describe("with the session tick off, the zip is what it always was", () => {
  // Taken at 04bfd7274 (before AQU-2502), with this fixture and this clock.
  const BEFORE = {
    original: "ed645b0019369dd328b535fea37b28dc079fd50279aeaf1cd8331028118b9fe2",
    wav: "0e77dd0877cd0de5ec1c3b99d987bc83243f90384e808c8339019a353edf7ebb",
  }

  it("the fixture reaches every branch of the writer", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode() })
    const zip = await JSZip.loadAsync(await result.blob.arrayBuffer())
    expect(Object.keys(zip.files)).toEqual([
      "Target_audio/MAT_ar_L0001_JHN_6_5_موسى.webm", // copied as saved
      "Target_audio/MAT_ar_L0002p1_JESUS.wav", // a cut take's pieces
      "Target_audio/MAT_ar_L0002p2_JESUS.wav",
      "Target_audio/MAT_ar_L0003_JESUS.wav", // its own volume and fades
      "Voices_2/MAT_ar_L0004_PETER_ROCK.webm", // a second track
      "Target_audio/MAT_ar_L0004_PETER_ROCK.wav", // trimmed
      "Target_audio/MAT_ar_L0005_CROWD.webm", // two lines voiced together
      "manifest.csv",
    ])
  })

  it("copies as saved: byte for byte the zip from before session files", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode() })
    expect(await sha256(result.blob)).toBe(BEFORE.original)
  })

  it("every recording as WAV: byte for byte the zip from before session files", async () => {
    const result = await exportAudioPerLine({ ...base, ...episode(), format: "wav" })
    expect(await sha256(result.blob)).toBe(BEFORE.wav)
  })
})
