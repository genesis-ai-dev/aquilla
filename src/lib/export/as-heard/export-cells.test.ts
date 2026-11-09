// AQU-2488 / review dev-io 7: exporting audio from the Text view said "No
// recordings found" on a file that has recordings. The workspace reads the
// open file's recordings for the timeline only in the Media and Transcribe
// views (or for someone who may add and remove lines), and the Export window
// was handed that read alone — empty in the Text view. A second read of the
// same file's recordings runs in every view; the export falls back to it.

import { describe, expect, it } from "vitest"
import type { CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { bookLine } from "./test-lines"
import { cellsForAudioExport } from "./export-cells"

const entry = (audioId: string): CellAudioEntry =>
  ({
    selectedAudioId: audioId,
    attachments: { [audioId]: { audioId, url: `frontier-audio://${audioId}`, slot: "recording", durationMs: 2000 } },
  }) as unknown as CellAudioEntry

describe("the lines an audio export is handed", () => {
  const lines = [bookLine("v1"), bookLine("v2")]
  const everyView = new Map([["v1", entry("audio-v1-1700000000-take.webm")]])

  it("in the Text view, where the timeline's read of the recordings is empty, still finds them", () => {
    const cells = cellsForAudioExport(lines, new Map(), everyView)
    expect(cells[0].selectedAudioId).toBe("audio-v1-1700000000-take.webm")
    expect(cells[0].attachments?.["audio-v1-1700000000-take.webm"]?.durationMs).toBe(2000)
  })

  it("in the Media view uses the timeline's own read", () => {
    const timeline = new Map([["v2", entry("audio-v2-1700000000-take.webm")]])
    const cells = cellsForAudioExport(lines, timeline, everyView)
    expect(cells.map((c) => c.selectedAudioId ?? null)).toEqual([null, "audio-v2-1700000000-take.webm"])
  })
})
