// AQU-2266: a take whose pieces are NOT one recording, as one player plays it:
// a LangQuest version's cards, each its own recording, or a cut take with a
// piece the Station saved over. Its parts play one after another on the TAKE's
// clock: 0 is the first part's first kept moment, and each part follows the
// one before. A take whose pieces share a recording has no parts: it plays,
// and is drawn, on that recording's clock (piecesWindowSec, useCellAudio).

import { effectiveAttachmentDurationMs } from "@/lib/timeline/lane-timing"
import { selectedPieceIds } from "@/lib/sync/cell-audio-read-types"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"

export interface TakePart {
  audioId: string
  url: string
  /** What plays of its recording, in that recording's seconds (null = to its end). */
  startSec: number
  endSec: number | null
  /** Where it plays in the take, and for how long. */
  atSec: number
  lenSec: number
}

interface PartSource {
  audioId?: string
  url?: string
  trimStartMs?: number | null
  trimEndMs?: number | null
  durationMs?: number | null
}

/** Do these pieces come from more than one recording? */
export function inSeparateRecordings(pieces: readonly { url?: string }[]): boolean {
  return pieces.some((p) => p.url !== pieces[0].url)
}

/** `pieces` (in the order they play) as parts on the take's clock. */
export function takePartsOf(pieces: readonly (PartSource & { audioId: string; url: string })[]): TakePart[] {
  let atSec = 0
  return pieces.map((p) => {
    const startSec = (p.trimStartMs ?? 0) / 1000
    const lenSec = (effectiveAttachmentDurationMs({
      durationMs: p.durationMs ?? undefined, trimStartMs: p.trimStartMs ?? undefined, trimEndMs: p.trimEndMs ?? undefined,
    }) ?? 0) / 1000
    const part = { audioId: p.audioId, url: p.url, startSec, endSec: p.trimEndMs == null ? null : p.trimEndMs / 1000, atSec, lenSec }
    atSec += lenSec
    return part
  })
}

/** The parts of the take `audioId` belongs to; null when its pieces share a recording. */
export function selectedTakeParts(
  attachments: Record<string, CodexCellAttachment> | undefined,
  audioId: string | null | undefined,
): TakePart[] | null {
  if (!attachments || !audioId) return null
  const pieces = selectedPieceIds(attachments, audioId).map((id) => ({ ...attachments[id], audioId: id }))
  return pieces.length > 1 && inSeparateRecordings(pieces) ? takePartsOf(pieces) : null
}

/** How long the whole take plays. */
export function partsTotalSec(parts: readonly TakePart[]): number {
  const last = parts[parts.length - 1]
  return last ? last.atSec + last.lenSec : 0
}

/** The part playing at a moment of the take (its last one, past the end). */
export function partIndexAt(parts: readonly TakePart[], sec: number): number {
  for (let i = 0; i < parts.length - 1; i++) if (sec < parts[i].atSec + parts[i].lenSec) return i
  return parts.length - 1
}
