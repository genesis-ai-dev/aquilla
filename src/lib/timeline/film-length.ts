// AQU-2488 (second review, Nov 9): a film's length, as its file stores it.
// Kept apart from the timeline's line helpers so the organization's export can
// read it without loading anything else.

import type { CellData } from "@/hooks/useCells"
import { sourceClipAudioForCell } from "@/lib/audio/track-audio"

/**
 * AQU-2488 (second review, Nov 9): HOW LONG A FILM IS, AS ITS FILE STORES IT.
 * A film brought into a file (Upload files, or a video dropped on an empty
 * file) is that file's own upload: its sound is attached to the file's lines
 * as their Source audio, each with the length the import measured
 * (lib/import, lib/timeline/attach-media), and the file's film is that same
 * upload. So its length is read here, the same whichever view the Export
 * window was opened from and in Data egress, rather than from the film
 * player, which knows it only once the Media view has loaded the film.
 *
 * Null for a film linked from the web (a YouTube or streamed address): the
 * app stores no length for it anywhere.
 */
export function uploadedFilmLengthSec(cells: readonly CellData[], filmUrl: string | null | undefined): number | null {
  if (!filmUrl) return null
  let longest = 0
  for (const cell of cells) {
    const clip = sourceClipAudioForCell(cell)
    if (clip?.url !== filmUrl) continue
    const ms = cell.attachments?.[clip.audioId]?.durationMs
    if (ms != null && Number.isFinite(ms) && ms > longest) longest = ms
  }
  return longest > 0 ? longest / 1000 : null
}
