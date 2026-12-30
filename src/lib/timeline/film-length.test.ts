import { describe, expect, it } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { uploadedFilmLengthSec } from "./film-length"

const clip = "audio-f1-1793000000000-abc.mov"
const line = (att: Record<string, unknown>, extra: Partial<CellData> = {}): CellData => ({
  id: "c1", fileId: "f1", medium: "media", selectedAudioId: clip, startTime: 0, endTime: 60,
  attachments: { [clip]: { type: "audio", ...att } },
  ...extra,
} as unknown as CellData)

// AQU-2488 (second review, Nov 9): a film's length, as stored with its file:
// an uploaded film is attached to its file's lines as their Source audio, with
// the length the import measured (lib/import, lib/timeline/attach-media). The
// exports read it there, however the Export window was opened.
describe("uploadedFilmLengthSec (AQU-2488 second review)", () => {
  const film = "frontier-audio://p/f1/f1-clip.mov"
  const piece = (id: string, lo: number, hi: number): CellData =>
    ({ ...line({ url: film, durationMs: 2_700_000, trimStartMs: lo, trimEndMs: hi, role: "source" }), id })

  it("is the length the import stored for the upload, on any line that plays it", () => {
    expect(uploadedFilmLengthSec([piece("c1", 0, 60_000), piece("c2", 60_000, 120_000)], film)).toBe(2700)
  })

  it("is not known for a film linked from the web, nor for a file with no film", () => {
    expect(uploadedFilmLengthSec([piece("c1", 0, 60_000)], "https://cdn.example.com/episode1/master.m3u8")).toBeNull()
    expect(uploadedFilmLengthSec([piece("c1", 0, 60_000)], null)).toBeNull()
  })
})
