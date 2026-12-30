// AQU-2924: a line can wait minutes for a speech engine before it is voiced.
// Meanwhile a person may edit its words, record it, or pick another of its
// takes. Two rules follow: it is spoken with the words it has when it is sent,
// and a take a person chose meanwhile keeps playing, with the new one added
// beside it.

import type { CellData } from "@/hooks/useCells"
import type { CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { slotSelections } from "@/lib/sync/cell-audio-read-types"
import { emitCellAudioSelect } from "@/lib/sync/events-emit"
import { GENERATED_VOICE_SLOT, slotsForTrack, trackIdForSlot } from "@/lib/timeline/track-slots"
import { shadowInLane, subscribeOptimisticAudioAttachment } from "./audio-attachments-bus"
import { isOwnTake } from "./own-take"

type LineRef = Pick<CellData, "id" | "fileId" | "medium">

/** A line's takes and which one is chosen in each slot: a line with its audio
 *  merged in, or its entry in the takes read. */
export interface LineTakes {
  selectedBySlot?: Record<string, string>
  selectedAudioId?: string | null
  selectedGeneratedVoiceAudioId?: string | null
  attachments?: Record<string, { slot?: string; pieceOf?: string | null; role?: "dub" | "source" | null; label?: string | null; isDeleted?: boolean } | undefined>
}

/** A line as it is now. Each reads undefined once the line is no longer on
 *  screen (another file or language is open): not known, not empty. */
export interface LiveLine {
  text(): string | undefined
  takes(): LineTakes | undefined
}

export type LiveLineOf = (line: Pick<CellData, "id" | "fileId">) => LiveLine

function selections(takes: LineTakes | undefined): Record<string, string> {
  return slotSelections({
    ...(takes?.selectedBySlot ? { selectedBySlot: takes.selectedBySlot } : {}),
    selectedAudioId: takes?.selectedAudioId ?? null,
    selectedGeneratedVoiceAudioId: takes?.selectedGeneratedVoiceAudioId ?? null,
  } as CellAudioEntry)
}

/** The line's own take that sounds on `slot`'s track, a cut take as one. */
function playing(line: LineRef, takes: LineTakes | undefined, slot: string): { slot: string; take: string } | null {
  const chosen = selections(takes)
  for (const s of slotsForTrack(trackIdForSlot(slot))) {
    const id = chosen[s]
    const att = id ? takes?.attachments?.[id] : undefined
    if (id && !att?.isDeleted && isOwnTake(line, id, att)) return { slot: s, take: att?.pieceOf ?? id }
  }
  return null
}

export interface FollowedTakes {
  /** The line's takes, as last known. */
  takes(): LineTakes | undefined
  /** A person has chosen another take than the one playing when this began. */
  chosenMeanwhile(): boolean
  /**
   * What `slot` has to be set back to once a new take is attached there, which
   * selects it: the take chosen in it now, or null for none. Undefined when the
   * new take may keep the slot.
   */
  putBack(slot: string): string | null | undefined
  stop(): void
}

/**
 * Follow a line's takes from now until a new one lands on `slot`'s track.
 * `line` as the work began is in `start`, used when it is off screen. `was` names the take the work
 * began from, when that is not simply the one playing then.
 */
export function followTakes(
  line: LineRef,
  start: LineTakes | undefined,
  slot: string,
  opts: { live?: LiveLine; was?: string; lane?: string } = {},
): FollowedTakes {
  const from = opts.live?.takes() ?? start
  // Choices made on this device, for when the line is off screen by the end.
  let seen = from
  const stop = subscribeOptimisticAudioAttachment(line.fileId, (cellId, shadow) => {
    if (cellId !== line.id || !shadowInLane(shadow, opts.lane ?? "")) return
    const selectedBySlot = { ...selections(seen) }
    const attachments = { ...seen?.attachments }
    if (shadow.kind === "attach") {
      attachments[shadow.att.audioId] = shadow.att
      if (shadow.claimsSelection) selectedBySlot[shadow.att.slot] = shadow.att.audioId
    } else if (shadow.kind === "deselect") {
      delete selectedBySlot[shadow.slot]
    } else if (shadow.kind === "remove") {
      delete attachments[shadow.audioId]
      for (const [s, id] of Object.entries(selectedBySlot)) if (id === shadow.audioId) delete selectedBySlot[s]
    } else return
    seen = { selectedBySlot, attachments }
  })
  const was = opts.was ?? playing(line, from, slot)?.take ?? null
  const takes = () => opts.live?.takes() ?? seen
  const theirs = () => {
    const now = playing(line, takes(), slot)
    return now && now.take !== was ? now : null
  }
  return {
    takes,
    chosenMeanwhile: () => theirs() != null,
    putBack(landing) {
      const now = theirs()
      if (!now) return undefined
      // Their take is in a slot that sounds before this one: it still will.
      const order = slotsForTrack(trackIdForSlot(landing))
      if (order.indexOf(now.slot) < order.indexOf(landing)) return undefined
      return selections(takes())[landing] ?? null
    },
    stop,
  }
}

/** Set `slot` back to what `FollowedTakes.putBack` said. The new take must
 *  have been drawn without claiming the slot. */
export async function putBackChoice(
  where: { projectId: string; fileId: string; cellId: string; slot: string; author: string; targetLang?: string; clientTs?: number },
  audioId: string | null | undefined,
): Promise<void> {
  if (audioId !== undefined) await emitCellAudioSelect({ ...where, audioId })
}

/**
 * For a run over many lines: follow each from the start of the run, and hand
 * `generateCellVoice` what one needs as its turn comes.
 */
export function followForVoicing(
  lines: readonly CellData[],
  opts: { liveLine?: LiveLineOf; lane?: string },
): { of(line: CellData): { currentText?: () => string | undefined; land: () => { putBack?: string | null } }; stop(): void } {
  const byLine = new Map<CellData, { live: LiveLine | undefined; followed: FollowedTakes }>()
  for (const line of lines) {
    if (byLine.has(line)) continue
    const live = opts.liveLine?.(line)
    byLine.set(line, { live, followed: followTakes(line, line, GENERATED_VOICE_SLOT, { live, lane: opts.lane }) })
  }
  return {
    of(line) {
      const { live, followed } = byLine.get(line) ?? {}
      return {
        ...(live ? { currentText: () => live.text() } : {}),
        land: () => ({ putBack: followed?.putBack(GENERATED_VOICE_SLOT) }),
      }
    },
    stop() { for (const { followed } of byLine.values()) followed.stop() },
  }
}
