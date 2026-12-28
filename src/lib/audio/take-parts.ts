// AQU-2266: a take whose pieces are NOT one recording, as one player plays it:
// a LangQuest version's cards, each its own recording, or a cut take with a
// piece the Station saved over. Its parts play one after another on the TAKE's
// clock: 0 is the first part's first kept moment, and each part follows the
// one before. A take whose pieces share a recording has no parts: it plays,
// and is drawn, on that recording's clock (piecesWindowSec, useCellAudio).

import { effectiveAttachmentDurationMs } from "@/lib/timeline/lane-timing"
import { selectedPieceIds } from "@/lib/sync/cell-audio-read-types"
import { isCardTake, takeOrderKnown, type OrderablePiece } from "@/lib/sync/piece-order"
import { LocalizedError } from "@/lib/errors/localized-error"
import { t } from "@/lib/i18n/standalone"
import type { CodexCellAttachment, WordTiming } from "@/lib/codex-editor/types"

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

/** The cards of the LangQuest version `audioId` belongs to; null for any other take. */
export function cardPiecesOf(
  attachments: Record<string, CodexCellAttachment> | undefined,
  audioId: string | null | undefined,
): TakePart[] | null {
  if (!attachments || !audioId) return null
  return isCardTake(selectedPieceIds(attachments, audioId).map((id) => [id, attachments[id]] as const))
    ? selectedTakeParts(attachments, audioId)
    : null
}

/**
 * Stops a write that would keep a LangQuest version's cards in an order nobody
 * knows: an older server does not say where a replaced card plays.
 */
export function assertTakeOrderKnown(pieces: readonly (OrderablePiece & { audioId: string })[]): void {
  if (!takeOrderKnown(pieces.map((p) => [p.audioId, p] as const))) throw new LocalizedError(t("error.network.serverError"))
}

/** How long the whole take plays. */
export function partsTotalSec(parts: readonly TakePart[]): number {
  const last = parts[parts.length - 1]
  return last ? last.atSec + last.lenSec : 0
}

/** The part playing at a moment of the take (its last one, past the end). One
 *  whose length nobody knows is never passed over: what follows it is not
 *  placed until it is measured. */
export function partIndexAt(parts: readonly TakePart[], sec: number): number {
  for (let i = 0; i < parts.length - 1; i++) if (!(parts[i].lenSec > 0) || sec < parts[i].atSec + parts[i].lenSec) return i
  return parts.length - 1
}

/** A short name for a recording, for the words said in it (`WordTiming.clip`). */
export function clipTag(url: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < url.length; i++) h = Math.imul(h ^ url.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(16).padStart(8, "0")
}

/**
 * A take's word timings on the clock its player reports. Each word is stored
 * on its own recording's clock, so a card trimmed, or taken away, since it was
 * transcribed never shifts another card's words. A word no part plays (it was
 * trimmed off, or its card is gone) is left out: nothing says it now.
 */
export function takeWordTimes(
  attachments: Record<string, CodexCellAttachment> | undefined,
  audioId: string | null | undefined,
  timings: WordTiming[] | undefined,
): WordTiming[] | undefined {
  if (!timings?.length || !audioId) return timings
  const parts = selectedTakeParts(attachments, audioId)
  const own = clipTag(attachments?.[audioId]?.url ?? "")
  if (!parts) return timings.some((w) => w.clip) ? timings.filter((w) => (w.clip ?? own) === own) : timings
  return parts.flatMap((part) => {
    const tag = clipTag(part.url)
    const endSec = part.endSec ?? Infinity
    return timings.flatMap((w) => {
      const mid = (w.t0 + w.t1) / 2
      if ((w.clip ?? own) !== tag || mid < part.startSec || mid >= endSec) return []
      const at = (sec: number) => part.atSec + Math.min(endSec, Math.max(part.startSec, sec)) - part.startSec
      return [{ ...w, t0: at(w.t0), t1: at(w.t1) }]
    })
  })
}

/** `takeWordTimes` for the take a line has selected: its own, or its
 *  generated voice. */
export function lineWordTimes(
  line: { attachments?: Record<string, CodexCellAttachment>; audioTimings?: Record<string, WordTiming[]> },
  audioId: string | null | undefined,
): WordTiming[] | undefined {
  return audioId ? takeWordTimes(line.attachments, audioId, line.audioTimings?.[audioId]) : undefined
}
