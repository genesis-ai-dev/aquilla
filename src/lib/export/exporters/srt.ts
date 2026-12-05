// SRT (SubRip) exporter. Produces a subtitle file from timed cells: sequential
// cue numbers, `HH:MM:SS,mmm --> HH:MM:SS,mmm` timecode lines, translated text
// (falling back to source for untranslated cells — Matecat-style draft export).
// Inline subtitle markup (<i>, <b>, <font>) in the text is passed through
// verbatim: SRT payload tags are content, not formatting to strip.
//
// AQU-2645: the body rules themselves now live in `export/subtitle-serialize.ts`,
// shared with the sync-worker's round-trip export so an SRT pulled through the
// Agent API is the same file this writes. What stays here is resolving WHICH
// cells become cues and what text each one carries — the part that needs the
// app's cell views.
import type { CellData } from "@/hooks/useCells"
import { effectiveSourceText } from "@/lib/cell-text"
import { isUserAddedLine } from "@/lib/timeline/user-lines"
import { formatSrtTimestamp, serializeSrt, type SubtitleCue } from "@/lib/export/subtitle-serialize"
import { sortedByTime } from "./subtitle-order"

/** Format seconds as an SRT timestamp (HH:MM:SS,mmm). */
export function formatSrtTime(seconds: number): string {
  return formatSrtTimestamp(seconds * 1000)
}

/** SRT export. Each timed cell becomes a numbered cue; cells without
 *  timecodes are skipped (same contract as exportVtt). */
export function exportSrt(cells: CellData[]): Blob {
  const cues: SubtitleCue[] = []
  for (const cell of sortedByTime(cells)) {
    if (cell.startTime == null || cell.endTime == null) continue
    const text = (cell.translated || effectiveSourceText(cell) || "").trim()
    // Same carve-out as the VTT exporter: a line someone added keeps its cue
    // even while it is still blank, because its timing is real work. Cue
    // numbers stay sequential because the serializer numbers the list.
    if (!text && !isUserAddedLine(cell)) continue
    cues.push({ startMs: cell.startTime * 1000, endMs: cell.endTime * 1000, text })
  }
  return new Blob([serializeSrt(cues)], { type: "application/x-subrip;charset=utf-8" })
}
