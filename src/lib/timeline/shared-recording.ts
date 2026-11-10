// AQU-2488 (review, Nov 9): ONE RECORDING OVER SEVERAL LINES, OR ONE RECORDING
// PLACED SEVERAL TIMES. The rule, written once.
//
// Two different things put the same stored recording on more than one line:
//
//   - ONE RECORDING COVERING SEVERAL LINES. A chapter uploaded as one file and
//     attached whole to each of its verses (bulk upload gives every verse a
//     take of its own over the same file), or a voice generated for several
//     lines together ("Voice together", attached untrimmed to each). It is one
//     performance of all of them: it PLAYS ONCE, from the first of them.
//
//   - THE SAME RECORDING PLACED MORE THAN ONCE. A sound effect on line 3 and
//     again on line 40, or one recording cut into slices (the boundary editor
//     gives each line its own window of it). Each is its own placement: it
//     PLAYS AT EACH PLACE.
//
// They are told apart like this, line by line in play order, on one track.
// A line's take CONTINUES the recording of the line before it when:
//   1. the line before it holds a take on that track too — a line between
//      with none, or with another recording, ends the run — and neither take
//      is cut into pieces;
//   2. and both are the same stored recording with the same window of it (the
//      same trim start and trim end): another slice is another placement.
// Hidden lines are passed over: their takes never sound, so they neither
// carry a run nor break one.
//
// THE LIMIT OF THE RULE. Nothing a line stores says whether a recording was
// made for several lines or reused on them, so the same sound placed on two
// NEIGHBOURING lines, with nothing between them on its track, is taken as one
// recording over both, and plays once. Asking the file's clock as well (does
// the next line start while the recording is still sounding?) was tried and
// is not used: a chapter or a voice generated for several lines is often
// shorter than its lines' times, and that question then repeated it at the
// later lines, which is the worse mistake.
//
// Used by the export's list (lib/export/as-heard/list). Play is to use the
// same answer (AQU-2500): following the recordings, the continuing lines' takes
// come off before the layout (as the list does), and following the source the
// planner answers "keep" for a continuing line instead of starting the
// recording again over itself.

import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import { resolveTargetPieces } from "@/lib/audio/track-audio"
import { isHiddenCell } from "@/lib/cells/hidden"
import { RECORDING_SLOT, isDefaultTrackSlot } from "@/lib/timeline/track-slots"

/** Lines that share one recording on one track, in play order. */
export interface RecordingRun {
  /** The track's storage slot (`recording` for the main one). */
  slot: string
  /** At least two; the first is the line that carries the sound. */
  cellIds: string[]
}

/** The recording and the part of it a take plays: two takes with the same
 *  key are the same sound. */
function windowKey(att: CodexCellAttachment): string {
  const start = att.trimStartMs != null && att.trimStartMs > 0 ? att.trimStartMs : 0
  const end = att.trimEndMs != null && (att.durationMs == null || att.trimEndMs < att.durationMs) ? att.trimEndMs : "end"
  return `${att.url}\u0000${start}\u0000${end}`
}

/**
 * Every run of lines whose takes on the track `slot` (absent: the main one)
 * are ONE recording covering them, in the order the lines are handed in —
 * which must be play order (`programmeLines`, or time order following the
 * source). Lines it leaves out each play their own take.
 */
export function recordingRuns(lines: readonly CellData[], slot?: string): RecordingRun[] {
  const trackSlot = slot == null || isDefaultTrackSlot(slot) ? undefined : slot
  const runs: RecordingRun[] = []
  let key: string | null = null
  let cellIds: string[] = []
  const close = () => {
    if (cellIds.length > 1) runs.push({ slot: slot ?? RECORDING_SLOT, cellIds })
    key = null
    cellIds = []
  }
  for (const cell of lines) {
    if (isHiddenCell(cell)) continue
    const pieces = resolveTargetPieces(cell, trackSlot)
    const att = pieces.length === 1 ? cell.attachments?.[pieces[0].audioId] : undefined
    if (!att?.url) {
      close()
      continue
    }
    const next = windowKey(att)
    if (next !== key) {
      close()
      key = next
    }
    cellIds.push(cell.id)
  }
  close()
  return runs
}

/**
 * For every line whose take on the track `slot` continues the recording of
 * the lines before it: the line that carries it (the first of its run).
 */
export function sharedRecordingCarriers(lines: readonly CellData[], slot?: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const run of recordingRuns(lines, slot)) {
    for (const id of run.cellIds.slice(1)) out.set(id, run.cellIds[0])
  }
  return out
}
