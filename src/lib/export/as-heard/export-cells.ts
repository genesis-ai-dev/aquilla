// AQU-2488 / review dev-io 7 (Nov 9): EXPORT FROM THE TEXT VIEW FINDS THE
// RECORDINGS.
//
// The workspace reads the open file's recordings twice. One read feeds the
// timeline, the seek context and the transcribe counts, and runs only in the
// Media and Transcribe views (or for someone who may add and remove lines).
// The other runs in every view, for audio validation and the file's audio
// figures. The Export window was handed lines merged with the first read
// alone, so opened from the Text view, by someone who may not add or remove
// lines, every audio export answered "No recordings found in this file".
//
// The export takes the timeline's read when it holds anything (so the Media
// view exports exactly what it draws), and otherwise the read that every view
// has.

import type { CellData } from "@/hooks/useCells"
import { mergeCellsWithAudio } from "@/hooks/useFileAudioAttachments"
import type { CellAudioEntry } from "@/lib/sync/cell-audio-read-types"

export function cellsForAudioExport(
  cells: CellData[],
  timelineAudio: Map<string, CellAudioEntry>,
  everyViewAudio: Map<string, CellAudioEntry>,
): CellData[] {
  return mergeCellsWithAudio(cells, timelineAudio.size > 0 ? timelineAudio : everyViewAudio)
}
