// AQU-2924: a run that voices lines can reach one of them long after it began:
// it works through the others first, and a speech engine can keep a line
// waiting for minutes. Meanwhile a person may edit the line's words, record it,
// pick another of its takes, delete it, or open another file or language.
//
// So every run (Make speech, Generate voices for all or for a selection, Change
// voice, and one line on its own) FOLLOWS its lines from its start, in the file
// and language it was started in:
//   - a line is spoken with the words it has when it is sent, never another
//     language's;
//   - a take a person recorded or picked since the start keeps playing, and the
//     new one is added beside it;
//   - a line that is gone is left out.

import type { CellData } from "@/hooks/useCells"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import type { CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { slotSelections } from "@/lib/sync/cell-audio-read-types"
import { emitCellAudioSelect } from "@/lib/sync/events-emit"
import { slotsForTrack, trackIdForSlot } from "@/lib/timeline/track-slots"
import { shadowInLane, subscribeOptimisticAudioAttachment } from "./audio-attachments-bus"
import { isOwnTake } from "./own-take"

type LineRef = Pick<CellData, "id" | "fileId">

/** A line's takes and which one is chosen in each slot: a line with its audio
 *  merged in, or its entry in the takes read. */
export interface LineTakes {
  selectedBySlot?: Record<string, string>
  selectedAudioId?: string | null
  selectedGeneratedVoiceAudioId?: string | null
  attachments?: Record<string, { slot?: string; pieceOf?: string | null; role?: "dub" | "source" | null; label?: string | null; isDeleted?: boolean } | undefined>
}

/** A line as it is on screen: its takes merged in, and the words it speaks (a
 *  heard line's are its subtitles'). */
export interface LineNow {
  cell: CellData
  text: string
}

/** Reads a line in ONE file and language, the ones open when the reader was
 *  made. "gone": it was deleted or merged away. Null: not known, because
 *  another file or language is open or the file is still loading. */
export type ReadLine = (line: LineRef) => LineNow | "gone" | null

/** Makes a reader for the file and language open right now. */
export type OpenLines = () => ReadLine

/** What the workspace has open, each read at the moment it is asked. */
export interface OpenPlace {
  file(): string | null
  lane(): string
  /** The language of the lines on screen; behind `lane` while it is switching. */
  shownLane(): string
  /** The open file's lines are all in. */
  settled(): boolean
  /** The line as the takes see it: the open file's, or a heard line's. */
  owner(cellId: string): { fileId: string; cell: CellData } | null
  /** A heard line's words are its subtitles'. */
  heardWords(cellId: string): string
  /** The file of the lines on screen; behind `file` while it is switching. */
  shownFile(): string | undefined
}

export function readOpenLines(place: OpenPlace): ReadLine {
  const file = place.file()
  const lane = place.lane()
  return ({ id, fileId }) => {
    if (place.file() !== file || place.lane() !== lane || place.shownLane() !== lane) return null
    const owner = place.owner(id)
    if (owner) {
      if (owner.fileId !== fileId) return null
      if (fileId !== file) return { cell: owner.cell, text: place.heardWords(id) }
      return owner.cell.fileId === file ? { cell: owner.cell, text: owner.cell.translated ?? "" } : null
    }
    return fileId === file && place.settled() && place.shownFile() === file ? "gone" : null
  }
}

/** The line was deleted or merged away: there is nothing to voice. */
export class LineGoneError extends Error {
  constructor() {
    super("The line is no longer in the file")
    this.name = "LineGoneError"
  }
}

function selections(takes: LineTakes | undefined): Record<string, string> {
  return slotSelections({
    ...(takes?.selectedBySlot ? { selectedBySlot: takes.selectedBySlot } : {}),
    selectedAudioId: takes?.selectedAudioId ?? null,
    selectedGeneratedVoiceAudioId: takes?.selectedGeneratedVoiceAudioId ?? null,
  } as CellAudioEntry)
}

/** The line's own take that sounds on `slot`'s track, a cut take as one. */
function playing(line: CellData, takes: LineTakes | undefined, slot: string): { slot: string; take: string } | null {
  const chosen = selections(takes)
  for (const s of slotsForTrack(trackIdForSlot(slot))) {
    const id = chosen[s]
    const att = id ? takes?.attachments?.[id] : undefined
    if (id && !att?.isDeleted && isOwnTake(line, id, att)) return { slot: s, take: att?.pieceOf ?? id }
  }
  return null
}

export interface FollowedLine {
  gone(): boolean
  /** Its file and language are the ones on screen. */
  onScreen(): boolean
  /** Its words now, or as last read. Undefined if they never were. */
  text(): string | undefined
  /** The run saved these words on it. */
  said(text: string): void
  /** The line now, or as it was with what this device has done to its takes since. */
  cell(): CellData
  takes(): LineTakes | undefined
  /** `audioId` is still what `slot` holds. */
  holds(slot: string, audioId: string): boolean
  /**
   * What `slot` has to be set back to once a new take is attached there, which
   * selects it: the take chosen in it now, or null for none. Undefined when the
   * new take may keep the slot, because nobody has chosen another take on that
   * track since the run began (or since its own last take).
   */
  putBack(slot: string): string | null | undefined
  /** The run has just made this take on the line. */
  made(audioId: string): void
  lastMade(): string | undefined
  stop(): void
}

export interface FollowOptions {
  read?: ReadLine
  /** The run's language; absent for the default lane. */
  lane?: string
}

/** Follow one line from now. `line` is how it reads as the run begins. */
export function followLine(line: CellData, { read, lane = "" }: FollowOptions = {}): FollowedLine {
  const now = () => read?.(line) ?? null
  const first = now()
  const start: CellData = first && first !== "gone" ? first.cell : line
  let words = first && first !== "gone" ? first.text : undefined
  const own = new Set<string>()
  let last: string | undefined

  // Choices made on this device, for when the line is off screen by the end.
  let seen: LineTakes = start
  const stop = subscribeOptimisticAudioAttachment(line.fileId, (cellId, shadow) => {
    if (cellId !== line.id || !shadowInLane(shadow, lane)) return
    // A change whose language isn't known yet was made in the one on screen.
    const mine = shadow.kind === "attach" && own.has(shadow.att.audioId)
    if (shadow.lane === undefined && !mine && read && now() === null) return
    const selectedBySlot = { ...selections(seen) }
    const attachments = { ...seen.attachments }
    if (shadow.kind === "attach") {
      attachments[shadow.att.audioId] = { ...shadow.att, type: "audio" } as CodexCellAttachment
      if (shadow.claimsSelection) selectedBySlot[shadow.att.slot] = shadow.att.audioId
    } else if (shadow.kind === "deselect") {
      delete selectedBySlot[shadow.slot]
    } else if (shadow.kind === "remove") {
      delete attachments[shadow.audioId]
      for (const [s, id] of Object.entries(selectedBySlot)) if (id === shadow.audioId) delete selectedBySlot[s]
    } else return
    seen = {
      attachments, selectedBySlot,
      selectedAudioId: selectedBySlot.recording ?? null,
      selectedGeneratedVoiceAudioId: selectedBySlot.generatedVoice ?? null,
    }
  })

  const cell = (): CellData => {
    const live = now()
    return live && live !== "gone" ? live.cell : { ...start, ...seen } as CellData
  }
  return {
    gone: () => now() === "gone",
    onScreen: () => !read || now() !== null,
    text() {
      const live = now()
      if (live && live !== "gone") words = live.text
      return words
    },
    said(text) { words = text },
    cell,
    takes: cell,
    // Both views: the screen can be a moment behind this device's own changes.
    holds: (slot, audioId) => selections(cell())[slot] === audioId && selections(seen)[slot] === audioId,
    putBack(slot) {
      const was = last ?? playing(line, start, slot)?.take
      const sounds = playing(line, cell(), slot)
      if (!sounds || sounds.take === was) return undefined
      // Their take is in a slot that sounds before this one: it still will.
      const order = slotsForTrack(trackIdForSlot(slot))
      if (order.indexOf(sounds.slot) < order.indexOf(slot)) return undefined
      return selections(cell())[slot] ?? null
    },
    made(audioId) { own.add(audioId); last = audioId },
    lastMade: () => last,
    stop,
  }
}

export interface FollowedLines {
  of(line: LineRef): FollowedLine | undefined
  stop(): void
}

/** Follow every line of a run from its start. */
export function followLines(lines: readonly CellData[], opts: FollowOptions): FollowedLines {
  const key = (line: LineRef) => `${line.fileId}\u0000${line.id}`
  const byLine = new Map<string, FollowedLine>()
  for (const line of lines) if (!byLine.has(key(line))) byLine.set(key(line), followLine(line, opts))
  return {
    of: (line) => byLine.get(key(line)),
    stop() { for (const followed of byLine.values()) followed.stop() },
  }
}

/** Set `slot` back to what `FollowedLine.putBack` said. The new take must
 *  have been drawn without claiming the slot. */
export async function putBackChoice(
  where: { projectId: string; fileId: string; cellId: string; slot: string; author: string; targetLang?: string },
  audioId: string | null | undefined,
): Promise<void> {
  if (audioId !== undefined) await emitCellAudioSelect({ ...where, audioId })
}
