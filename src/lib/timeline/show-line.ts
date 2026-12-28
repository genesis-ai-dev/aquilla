// AQU-2503 (Sam, Nov 9): BRINGING A HIDDEN LINE BACK.
//
// "given hiding is intended as a more reversible removal, lets treat it that
// way in the timeline. we essentially remove that chip/cell entirely. if it
// needs to be added back, we need to present the user with choices of how to
// deal with timings/chips around that cell."
//
// While a line is hidden it is gone from the timeline (lib/timeline/
// media-lines): following the recordings the lines after it close up, and
// following the source its time is a gap that a neighbour may be stretched
// over or a new line put in. So "Show cell" may need room the line no longer
// has. This module decides, from the lines alone, whether showing it changes
// anything around it, the ways it can come back, what each would write, and
// the true one-line consequence of each — worked out on a trial layout, never
// assumed. It writes nothing; the workspace's window (components/timeline/
// ShowLineDialog) asks, and `requestShowCell` writes.
//
// ONE PATTERN FOR EVERY SHOW (Sam, Nov 10): "even if there's only one way to
// bring a hidden cell back, I think it's important that the user sees how
// it's going to come back and that they confirm". A Show that changes
// anything around the line always asks: with two ways, the window and its two
// choices; with one, a plain confirmation saying how it comes back. A Show
// that changes nothing around it is instant.
//
// FOLLOWING THE RECORDINGS (the open language only):
//   - Instant when the line is not laid out at all (a line with no times on
//     a timed file, a heading the project does not count, a cue file's
//     subtitle — laid out from the heard lines), when it is the last line of
//     its run, when the line after it would move less than 0.05 s, or when
//     nothing of it is heard, nor of any line that would move (a text-only
//     file: the owner, Nov 10, question 38).
//   - "Make room for it" (the default) writes nothing but the Show: the line
//     takes its room back and the lines after it move later — exactly where
//     they were before it was hidden, music included.
//   - "Bring it back without room": nothing moves.
//       · A line with no take is given a room of 0 (lib/timeline/line-room),
//         and shows as the marker at the seam.
//       · A line with a take: the next line's takes and pieces, on every
//         track, are pulled back over it by its length (their place
//         following the recordings only), so the next line comes in over the
//         returning one — an AQU-2432 overlap, the next take drawn red. A
//         take can be pulled back only to the start of the returning take on
//         its track, so a returning take that starts after a pause leaves the
//         lines after it that much later; the consequence says so.
//       · A line with a take whose next line has none: the next line's room
//         is closed by as much instead.
//       · It cuts nothing: where it would cut a line's original (its part of
//         an imported recording) — the next line's, or the returning line's,
//         which no room leaves unheard — it is not offered.
//   - Only "Make room for it" left: the confirmation, saying the lines after
//     it move.
//
// FOLLOWING THE SOURCE (the line's subtitle span):
//   - Instant when nothing else on its row overlaps its span by 0.2 s or
//     more (DECISIONS 4). Takes over its time do not count: takes may overlap.
//   - "Give it its old time back" (the default): a line that runs into its
//     time from before is trimmed to end where it starts, one that runs in
//     from after is trimmed to start where it ends. The neighbour's old end
//     is not stored, so it is trimmed to the returning line's start, not to
//     where it ended before (DECISIONS 2).
//   - "Fit it into the space that's left": the line is retimed into the
//     largest free stretch of its time, at least 0.2 s. Its takes move with
//     its start (their places are from it).
//   - A line now wholly inside its time, or one whose start crossed its
//     start, neither drawn choice can fix: only "Fit it into the space that's
//     left" is offered, when at least 0.2 s is free; else it comes back over
//     that line (DECISIONS 3).
//   - Locked timings: only the retimes allowed are offered; with none, it
//     comes back over the line across its time, as above.
//   - One way left — either choice alone, or "it comes back over line N" —
//     is the confirmation, with its own sentence.

import type { CellData } from "@/hooks/useCells"
import { resolveTargetPieces } from "@/lib/audio/track-audio"
import { isVisibleCell } from "@/lib/cells/hidden"
import type { AudioTimingMode } from "@/lib/parsers/types"
import { OVERLAP_EPS_SEC, subtitleSpanSec, targetChipGeom, type SpanSec } from "./lane-timing"
import { roomMsToStore, type LineRoomChange } from "./line-room"
import {
  isUnrecordedSlot,
  layOutProgramme,
  pullFloorSec,
  slotIndex,
  slotPieces,
  type BuildProgrammeOptions,
  type Programme,
  type ProgrammeSlot,
} from "./programme"
import { chapterOfCell, sequenceTimelineCells, type TimelineChapter } from "./sequence-timeline"
import { isDefaultTrackSlot, RECORDING_SLOT } from "./track-slots"

/** Following the recordings: a move under this is no move — no window. */
export const SHOW_MOVE_MIN_SEC = 0.05
/** Following the source: an overlap under this never opens the window (DECISIONS 4). */
export const SHOW_OVERLAP_MIN_SEC = 0.2
/** Following the source: the least free time "Fit it into the space that's left" fits into (DECISIONS 3). */
export const SHOW_FIT_MIN_SEC = 0.2
/** Two times this close are the same time. */
const SAME_SEC = 0.0005

/** A take's two places, as stored (null: none of its own there). */
export interface ShowTakePlaces { targetOffsetMs: number | null; recordingsOffsetMs: number | null }

/** One take's (or piece's) move, before and after. */
export interface ShowTakeMove {
  cellId: string
  audioId: string
  before: ShowTakePlaces
  after: ShowTakePlaces
}

/** One line's retime following the source, in seconds. */
export interface ShowRetime {
  cellId: string
  before: SpanSec
  after: SpanSec
}

/** What a choice writes besides the Show itself. Empty for "Make room for it". */
export interface ShowLineWrites {
  /** Following the recordings: rooms, in the open language (null clears). */
  rooms: LineRoomChange[]
  /** Following the recordings: takes' places there, in the open language. */
  places: ShowTakeMove[]
  /** Following the source: lines' times (a media line's subtitle span). */
  retimes: ShowRetime[]
}

/** What a person would see happen, in one line. */
export type ShowConsequence =
  /** These lines (in order) move, by `bySec` (later: positive; earlier:
   *  negative) — or, `uneven`, not all by as much (then no one number is said
   *  of them). */
  | { kind: "moves"; cellIds: string[]; bySec: number; uneven?: true }
  /** Nothing moves; its take plays over this line's. */
  | { kind: "over"; cellId: string }
  /** Nothing moves; it shows as the marker at the seam. */
  | { kind: "marker" }
  /** This line gets `bySec` less room; nothing after it moves. */
  | { kind: "narrows"; cellId: string; bySec: number }
  /** These lines are trimmed: an earlier one's end ("end"), a later one's start ("start"), or both. */
  | { kind: "trims"; cellIds: string[]; side: "end" | "start" | "both" }
  /** It comes back shorter — and, `over`, its take, which goes with its
   *  start and keeps its length, plays `bySec` over this line's. */
  | { kind: "shorter"; fromSec: number; toSec: number; over?: { cellId: string; bySec: number } }

export type ShowChoiceId = "makeRoom" | "withoutRoom" | "oldTime" | "fit"

export interface ShowChoice {
  id: ShowChoiceId
  writes: ShowLineWrites
  consequence: ShowConsequence
}

export type ShowLinePlan =
  /** Show it: nothing around it changes, so nothing to ask. */
  | { kind: "show"; why: "notLaidOut" | "last" | "noMove" | "free" }
  /** Ask: with two choices, the window (the first is the default); with
   *  one, the confirmation of how it comes back. */
  | {
      kind: "choose"
      timing: AudioTimingMode
      /** Following the recordings: the lines after it closed up. Following
       *  the source: these lines now run across its time. */
      reason: { kind: "closedUp" } | { kind: "across"; cellIds: string[] }
      /** Following the recordings: whether it has a take (what "without room" means). */
      recorded: boolean
      choices: ShowChoice[]
    }
  /** Following the source, nothing can make room (or may, with timings
   *  locked): confirmed as coming back over this line. */
  | { kind: "over"; cellId: string }

export interface ShowLineInput {
  /** The hidden line to show. */
  cellId: string
  timing: AudioTimingMode
  /**
   * The lines, in the file's order, the line included as it is stored
   * (hidden). Following the recordings: the run it is laid out in — the file,
   * or a book's chapter, as the timeline lays it out; a file laid out from
   * other lines (a cue file's heard lines) passes those, and the line, not
   * being among them, comes back with no window. Following the source: the
   * lines on its row.
   */
  lines: readonly CellData[]
  /** Following the recordings: the file's added tracks, as the timeline lays them in. */
  tracks?: Pick<BuildProgrammeOptions, "layerSlots" | "layerTrackSlots">
  /** Following the source: whether this line's time may be changed (locked timings). */
  mayRetime?(cellId: string): boolean
}

const NO_WRITES: ShowLineWrites = { rooms: [], places: [], retimes: [] }

/**
 * The planner's lines, read ON DEMAND from what is always loaded — the cell
 * store's lines with their takes — never from the timeline's own lists, which
 * are empty while no timeline is on screen: "Show cell" is most often pressed
 * in the Text table. The lines are laid out the way the timeline lays them
 * out for the file:
 *   - following the recordings, a file with a cue file is laid out from its
 *     heard lines (`heardLines`), which the subtitle is never among; a book is
 *     laid out one chapter at a time, headings following "Count headings as
 *     translatable content" (lib/timeline/sequence-timeline); any other file
 *     whole;
 *   - following the source, the file's own lines are its row.
 */
export function showLineInputFor(args: {
  cellId: string
  timing: AudioTimingMode
  /** The open file's lines, in order, every one (hidden ones too), with their takes. */
  fileLines: readonly CellData[]
  /** A cue file's heard lines when the file has one (loaded or not), else null. */
  heardLines: readonly CellData[] | null
  /** A book (a file with no times): its chapters and "Count headings". Null for a timed file. */
  book: { chapters: readonly TimelineChapter[]; countStructural: boolean } | null
  tracks?: ShowLineInput["tracks"]
  mayRetime?: ShowLineInput["mayRetime"]
}): ShowLineInput {
  const { cellId, timing, fileLines, heardLines, book, tracks, mayRetime } = args
  if (timing !== "audioFirst") return { cellId, timing, lines: fileLines, ...(mayRetime ? { mayRetime } : {}) }
  return { cellId, timing, lines: recordingsRunFor({ cellId, fileLines, heardLines, book }), tracks }
}

/**
 * The run a line is laid out in following the recordings, as the timeline
 * lays it out — the line in it as it is stored (hidden or not): a file with a
 * cue file, its heard lines; a book, the line's chapter, headings following
 * "Count headings as translatable content"; any other file, all of it.
 */
export function recordingsRunFor(args: {
  cellId: string
  fileLines: readonly CellData[]
  heardLines: readonly CellData[] | null
  book: { chapters: readonly TimelineChapter[]; countStructural: boolean } | null
}): CellData[] {
  const { cellId, fileLines, heardLines, book } = args
  if (heardLines) return [...heardLines]
  if (!book) return [...fileLines]
  // The line's chapter as the timeline draws it, with the line in it as it
  // would be shown, then as it is stored.
  const stored = fileLines.find((c) => c.id === cellId)
  const chapter = chapterOfCell(book.chapters, cellId)
  return sequenceTimelineCells(shown(fileLines, cellId), chapter, book.countStructural)
    .map((c) => (c.id === cellId && stored ? stored : c))
}

export function planShowLine(input: ShowLineInput): ShowLinePlan {
  return input.timing === "audioFirst" ? planFollowingRecordings(input) : planFollowingSource(input)
}

/**
 * Review (Nov 10), finding 10: "Show line" works the plan out again, and
 * applies what the window showed only while it still holds. If a
 * collaborator moved something meanwhile, the window asks again with the new
 * plan; if no choice is needed any more, the line is just shown. A stale
 * plan's places are never written.
 */
export function confirmShowPlan(
  shown: ShowLinePlan,
  now: ShowLinePlan,
  choiceId: ShowChoiceId | null,
): { kind: "apply"; choice: ShowChoice | null } | { kind: "ask"; plan: Extract<ShowLinePlan, { kind: "choose" } | { kind: "over" }> } {
  if (now.kind === "show") return { kind: "apply", choice: null }
  if (JSON.stringify(now) !== JSON.stringify(shown)) return { kind: "ask", plan: now }
  if (now.kind === "over") return { kind: "apply", choice: null }
  return { kind: "apply", choice: now.choices.find((c) => c.id === choiceId) ?? now.choices[0] }
}

/**
 * Review (Nov 10), finding 10: what pressing "Show line" does. Nothing when
 * the window was opened in another file than the one open now, or the line
 * was shown meanwhile; otherwise the plan is worked out again now, from the
 * lines as they are (`replan`), and `confirmShowPlan` settles it.
 */
export function pressShowLine(args: {
  shown: Extract<ShowLinePlan, { kind: "choose" } | { kind: "over" }>
  choiceId: ShowChoiceId | null
  openedInFileId: string | null
  openFileId: string | null
  stillHidden: boolean
  replan(): ShowLinePlan
}): { kind: "nothing" } | ReturnType<typeof confirmShowPlan> {
  if (args.openedInFileId !== args.openFileId || !args.stillHidden) return { kind: "nothing" }
  return confirmShowPlan(args.shown, args.replan(), args.choiceId)
}

// ── Following the recordings ─────────────────────────────────────────────────

function shown(lines: readonly CellData[], cellId: string): CellData[] {
  return lines.map((c) => (c.id === cellId ? ({ ...c, hidden: false } as CellData) : c))
}

/**
 * Review (Nov 10), finding 8: where a line's SOUND starts on the programme
 * clock — the earliest of its take, its original and its takes on other
 * tracks; null when nothing of it is heard (a stand-in). A pull-back can move
 * a line's card while a pause before its take keeps the take where it was.
 */
function soundStartSec(slot: ProgrammeSlot): number | null {
  let at = Infinity
  if (slot.targetWindow) at = Math.min(at, slot.startSec + (slotPieces(slot) ? slotPieces(slot)![0].atSec : (slot.targetLeadSec ?? 0)))
  if (slot.sourceWindow) at = Math.min(at, slot.startSec)
  for (const l of slot.layers ?? []) if (l.window) at = Math.min(at, slot.startSec + l.atSec)
  return Number.isFinite(at) ? at : null
}

/**
 * The lines after slot `at` of `trial` that are seen to start at least the
 * wobble away from where they start in `before` (which lacks the returning
 * line), in order, and how far they move (later is positive). A line is seen
 * where its sound starts, or, when nothing of it is heard yet (nobody has
 * recorded it), where its card starts — second review (Nov 10), finding 9:
 * "Make room for it" left such a line out though its card moved. Earlier is
 * possible too: an unrecorded line's stand-in follows the reading pace learnt
 * from the lines' takes, which a returning take changes — so the lines need
 * not all move by as much. Then they are `uneven`, and no one number is said
 * of them (third review, finding 7; fourth review, finding 9: one sentence).
 * The seconds are the first heard line's.
 */
function movesAfter(before: Programme, trial: Programme, at: number): { cellIds: string[]; bySec: number; uneven?: true } {
  const seenAt = (s: ProgrammeSlot) => soundStartSec(s) ?? s.startSec
  const moves: { cellId: string; by: number; heard: boolean }[] = []
  for (const slot of trial.slots.slice(at + 1)) {
    const was = before.byCellId.get(slot.cellId)
    if (!was) continue
    const by = seenAt(slot) - seenAt(was)
    if (Math.abs(by) < SHOW_MOVE_MIN_SEC) continue
    moves.push({ cellId: slot.cellId, by, heard: soundStartSec(slot) != null })
  }
  const ref = moves.find((m) => m.heard) ?? moves[0]
  const bySec = ref?.by ?? 0
  const even = moves.every((m) => Math.abs(m.by - bySec) < SHOW_MOVE_MIN_SEC)
  return { cellIds: moves.map((m) => m.cellId), bySec, ...(even ? {} : { uneven: true as const }) }
}

/**
 * How far the takes of `next` may all be pulled back together over `prev`:
 * each take on a track that sets line lengths only to the start of the
 * returning take on its track (`pullFloorSec`), so the line keeps its own
 * arrangement and no take is held at its floor alone.
 */
function pullRoomSec(prev: ProgrammeSlot, next: ProgrammeSlot): number {
  let room = Infinity
  if (next.targetWindow) {
    const start = next.startSec + (slotPieces(next) ? slotPieces(next)![0].atSec : (next.targetLeadSec ?? 0))
    room = Math.min(room, start - pullFloorSec(prev, null))
  }
  const firstOnTrack = new Map<string, number>()
  for (const l of next.layers ?? []) {
    if (!l.setsLength || !l.window || isDefaultTrackSlot(l.slot)) continue
    const at = next.startSec + l.atSec
    firstOnTrack.set(l.slot, Math.min(firstOnTrack.get(l.slot) ?? Infinity, at))
  }
  for (const [track, start] of firstOnTrack) room = Math.min(room, start - pullFloorSec(prev, track))
  return Number.isFinite(room) ? Math.max(0, room) : 0
}

/**
 * Review (Nov 10), finding 5: each take and piece of a line, on every track it
 * is laid in on, with the place the LAYOUT reads it at now, in ms — measured
 * as places are stored: from where the line would start (`naturalStartSec`),
 * a piece's without the pieces before it. Never the raw stored number: a take
 * with no place of its own following the recordings reads its place following
 * the source, and one that leads its line there (1 s before it, say) is laid
 * out on its line here. Moving a take from its raw number pulled it back too
 * far and put a cut take's pieces over each other.
 */
function placesAsLaidOut(slot: ProgrammeSlot, cell: CellData): { audioId: string; placeMs: number }[] {
  const pb = slot.pulledBackSec ?? 0
  const ms = (sec: number) => Math.round(sec * 1000)
  const out: { audioId: string; placeMs: number }[] = []
  const pieces = slotPieces(slot)
  if (pieces) {
    let heard = 0
    for (const p of pieces) {
      out.push({ audioId: p.audioId, placeMs: ms(p.atSec - pb - heard) })
      heard += p.end - p.start
    }
  } else {
    const main = resolveTargetPieces(cell)[0]
    if (main && slot.targetLenSec > 0) out.push({ audioId: main.audioId, placeMs: ms((slot.targetLeadSec ?? 0) - pb) })
  }
  const byTrack = new Map<string, NonNullable<ProgrammeSlot["layers"]>>()
  // (A layer on the main track is one of `pieces`, placed above.)
  for (const l of slot.layers ?? []) if (!isDefaultTrackSlot(l.slot)) byTrack.set(l.slot, [...(byTrack.get(l.slot) ?? []), l])
  for (const layers of byTrack.values()) {
    let heard = 0
    for (const l of layers) {
      // A take on a track made a layer: its clip's start, from the line's.
      if (!l.setsLength) { out.push({ audioId: l.audioId, placeMs: ms(l.anchorSec - pb) }); continue }
      out.push({ audioId: l.audioId, placeMs: ms(l.atSec - pb - (layers.length > 1 ? heard : 0)) })
      heard += l.window ? l.window.end - l.window.start : 0
    }
  }
  return out
}

function withPlaces(lines: readonly CellData[], places: readonly ShowTakeMove[]): CellData[] {
  if (places.length === 0) return [...lines]
  return lines.map((c) => {
    const mine = places.filter((p) => p.cellId === c.id)
    if (mine.length === 0 || !c.attachments) return c
    const attachments = { ...c.attachments }
    for (const p of mine) {
      const att = attachments[p.audioId]
      if (att) attachments[p.audioId] = { ...att, recordingsOffsetMs: p.after.recordingsOffsetMs ?? undefined }
    }
    return { ...c, attachments }
  })
}

/**
 * Second review (Nov 10), finding 6: whether `trial` plays any line's
 * original (its own part of an imported recording) shorter than `ref` does.
 * "Bring it back without room" moves and cuts nothing, so where it would cut
 * an original it is not offered — the returning line's, which no room leaves
 * unheard, as the next line's (finding 4).
 */
function cutsAnOriginal(ref: Programme, trial: Programme): boolean {
  const len = (s: ProgrammeSlot | undefined) => (s?.sourceWindow ? s.sourceWindow.end - s.sourceWindow.start : 0)
  return trial.slots.some((s) => len(s) < len(ref.byCellId.get(s.cellId)) - SAME_SEC)
}

function withRooms(lines: readonly CellData[], rooms: readonly LineRoomChange[]): CellData[] {
  return lines.map((c) => {
    const r = rooms.find((x) => x.cellId === c.id)
    if (!r) return c
    const { recordingsRoomMs: _was, ...rest } = c
    return (r.roomMs == null ? rest : { ...rest, recordingsRoomMs: r.roomMs }) as CellData
  })
}

function planFollowingRecordings(input: ShowLineInput): ShowLinePlan {
  const { cellId, lines, tracks } = input
  if (!lines.some((c) => c.id === cellId)) return { kind: "show", why: "notLaidOut" }
  const back = shown(lines, cellId)
  const before = layOutProgramme(lines, tracks).programme
  const after = layOutProgramme(back, tracks)
  const at = slotIndex(after.programme, cellId)
  if (at < 0) return { kind: "show", why: "notLaidOut" }
  const slot = after.programme.slots[at]
  const next = after.programme.slots[at + 1]
  if (!next) return { kind: "show", why: "last" }
  const was = before.byCellId.get(next.cellId)
  const delta = was ? next.startSec - was.startSec : 0
  if (delta < SHOW_MOVE_MIN_SEC) return { kind: "show", why: "noMove" }
  const moves = movesAfter(before, after.programme, at)
  // The owner (Nov 10, question 38): the window says what you will HEAR
  // move. When nothing of the line is heard, nor of any line "Make room for
  // it" moves (a text-only file: every line a stand-in), nothing you can hear
  // moves, and it is shown at once.
  const heard = (s: ProgrammeSlot | undefined) => s != null && soundStartSec(s) != null
  if (!heard(slot) && !moves.cellIds.some((id) => heard(after.programme.byCellId.get(id)))) return { kind: "show", why: "noMove" }

  const makeRoom: ShowChoice = {
    id: "makeRoom",
    writes: NO_WRITES,
    consequence: { kind: "moves", ...moves },
  }
  const recorded = !isUnrecordedSlot(slot)
  const trialOf = (cells: CellData[]) => layOutProgramme(cells, tracks).programme

  let withoutRoom: ShowChoice | null
  if (!recorded) {
    // No take here: no room at all, drawn as the marker at the seam.
    const rooms = [{ cellId, roomMs: 0 }]
    const trial = trialOf(withRooms(back, rooms))
    const moved = movesAfter(before, trial, at)
    withoutRoom = cutsAnOriginal(after.programme, trial) ? null : {
      id: "withoutRoom",
      writes: { ...NO_WRITES, rooms },
      consequence: moved.cellIds.length > 0 ? { kind: "moves", ...moved } : { kind: "marker" },
    }
  } else if (isUnrecordedSlot(next)) {
    // The next line has no take to come in over it, so only its ROOM can
    // give: closed so that it ends where it ended while this line was hidden.
    // (Its stand-in can change once this line's take is back — the reading
    // pace is learnt from the lines' takes — so it is measured from its end.)
    // Review (Nov 10), finding 4: that is "without room" only when nothing of
    // the next line is heard — a room shorter than its original cuts the
    // original, and its music is placed from where it would start, which
    // moves later — and when its room takes the whole length. Otherwise there
    // is no way to bring the line back without moving or cutting something,
    // and "Make room for it" is the one way.
    const heard = next.sourceWindow != null || (next.layers ?? []).some((l) => l.window)
    const roomSec = was ? was.startSec + was.slotLenSec - next.startSec : -1
    const rooms = [{ cellId: next.cellId, roomMs: roomMsToStore(Math.max(0, roomSec)) }]
    const later = !heard && was && roomSec >= 0 ? movesAfter(before, trialOf(withRooms(back, rooms)), at + 1) : null
    withoutRoom = later && later.cellIds.length === 0
      ? {
          id: "withoutRoom",
          writes: { ...NO_WRITES, rooms },
          consequence: { kind: "narrows", cellId: next.cellId, bySec: Math.max(0, was!.slotLenSec - roomSec) },
        }
      : null
  } else {
    // The next line comes in over it: every take and piece of it, on every
    // track, pulled back together, its place following the recordings only.
    const nextCell = after.lines.find((c) => c.id === next.cellId)!
    const pullMs = Math.round(Math.min(delta, pullRoomSec(slot, next)) * 1000)
    const places: ShowTakeMove[] = []
    for (const { audioId, placeMs } of placesAsLaidOut(next, nextCell)) {
      const att = nextCell.attachments?.[audioId]
      if (!att) continue
      const targetOffsetMs = att.targetOffsetMs ?? null
      places.push({
        cellId: nextCell.id,
        audioId,
        before: { targetOffsetMs, recordingsOffsetMs: att.recordingsOffsetMs ?? null },
        after: { targetOffsetMs, recordingsOffsetMs: placeMs - pullMs },
      })
    }
    const trial = trialOf(withPlaces(back, places))
    const moved = movesAfter(before, trial, at)
    withoutRoom = cutsAnOriginal(after.programme, trial) ? null : {
      id: "withoutRoom",
      writes: { ...NO_WRITES, places },
      consequence: moved.cellIds.length > 0 ? { kind: "moves", ...moved } : { kind: "over", cellId: next.cellId },
    }
  }
  // Sam (Nov 10): with "Make room for it" the one way, the person still sees
  // how it comes back and confirms — the lines after it move. (On a file with
  // an imported recording that is every Show: "without room" would leave the
  // returning line's original unheard.)
  const choices = withoutRoom ? [makeRoom, withoutRoom] : [makeRoom]
  return { kind: "choose", timing: "audioFirst", reason: { kind: "closedUp" }, recorded, choices }
}

/**
 * AQU-2503 (DECISIONS 9): HIDE PUTS THE NEXT LINE BACK ON ITS OWN START. When
 * the line being hidden is the one the next line comes in over (a take dragged
 * earlier over it, or "Bring it back without room"), hiding it would leave the
 * next line coming in over the line before instead, up to that take's start —
 * an overlap nobody made. So the next line goes back onto its own start: its
 * takes on the tracks that set line lengths so the earliest starts on the
 * line, and every take and piece of it, on every track, by the same amount,
 * so each keeps its place against the line's start (and "without room"
 * followed by Hide puts every place back as it was). Following the recordings
 * only; `lines` is the run as laid out now, the line still shown. Empty when
 * nothing comes in over it — over a line with no take a pull-back reads as
 * none (AQU-2432).
 */
export function hideLineResets(args: {
  cellId: string
  lines: readonly CellData[]
  tracks?: ShowLineInput["tracks"]
}): ShowTakeMove[] {
  const { cellId, lines, tracks } = args
  const laid = layOutProgramme(lines, tracks)
  const at = slotIndex(laid.programme, cellId)
  const next = at >= 0 ? laid.programme.slots[at + 1] : undefined
  const cell = next ? laid.lines.find((c) => c.id === next.cellId) : undefined
  if (!next || !cell) return []
  // How far before its own start the line comes in: its earliest take, as
  // laid out (review, Nov 10, finding 5).
  const pullMs = Math.round((next.pulledBackSec ?? 0) * 1000)
  const out: ShowTakeMove[] = []
  for (const { audioId, placeMs } of placesAsLaidOut(next, cell)) {
    const att = cell.attachments?.[audioId]
    if (!att) continue
    const recordingsOffsetMs = placeMs + pullMs
    // Review (Nov 10), finding 6: over a line with no take a pull-back reads
    // as none, but its number stays on the take, and with that line gone it
    // would apply against the line before. It is put where it is read now.
    const own = att.recordingsOffsetMs ?? null
    if (pullMs === 0 && (own == null || own === recordingsOffsetMs)) continue
    const targetOffsetMs = att.targetOffsetMs ?? null
    out.push({ cellId: cell.id, audioId, before: { targetOffsetMs, recordingsOffsetMs: own }, after: { targetOffsetMs, recordingsOffsetMs } })
  }
  return out
}

// ── Following the source ─────────────────────────────────────────────────────

function overlapSec(a: SpanSec, b: SpanSec): number {
  return Math.min(a.end, b.end) - Math.max(a.start, b.start)
}

/** The longest stretch of `span` that none of `others` covers, or null. */
function largestFree(span: SpanSec, others: readonly SpanSec[]): SpanSec | null {
  const covered = others
    .map((o) => ({ start: Math.max(span.start, o.start), end: Math.min(span.end, o.end) }))
    .filter((o) => o.end > o.start)
    .sort((a, b) => a.start - b.start)
  let best: SpanSec | null = null
  let from = span.start
  const consider = (start: number, end: number) => {
    if (end - start > SAME_SEC && (!best || end - start > best.end - best.start)) best = { start, end }
  }
  for (const c of covered) {
    consider(from, c.start)
    from = Math.max(from, c.end)
  }
  consider(from, span.end)
  return best
}

/** The line's takes as the timeline draws them, by track: each track's
 *  chosen take (or its pieces). */
function takeSpans(cell: CellData): { slot: string; span: SpanSec }[] {
  const slots = [undefined, ...Object.keys(cell.selectedBySlot ?? {}).filter((slot) => !isDefaultTrackSlot(slot))]
  const out: { slot: string; span: SpanSec }[] = []
  for (const slot of slots) {
    for (const piece of resolveTargetPieces(cell, slot)) {
      const geom = targetChipGeom(cell, cell.attachments?.[piece.audioId])
      if (geom && !geom.usingFallback) out.push({ slot: slot ?? RECORDING_SLOT, span: { start: geom.start, end: geom.end } })
    }
  }
  return out
}

/**
 * Browser pass (Nov 10), 3b: fitted into the space that's left, the line's
 * takes go with its start and keep their length (SPEC Part 4), so a take
 * longer than the space plays on over the next take on its track, drawn red.
 * How far, and whose: the take on the same track that starts next after it.
 * Null when none plays over another by more than the timeline shows.
 */
function fitTakeOver(cell: CellData, to: SpanSec, others: readonly CellData[]): { cellId: string; bySec: number } | null {
  // A text line's times are where its takes hang from; a media line's
  // subtitle span is not, so its takes stay where they are.
  const moved = cell.medium === "media" ? cell : ({ ...cell, startTime: to.start, endTime: to.end } as CellData)
  const theirs = others.flatMap((other) => takeSpans(other).map((t) => ({ ...t, cellId: other.id })))
  let worst: { cellId: string; bySec: number } | null = null
  for (const own of takeSpans(moved)) {
    const next = theirs
      .filter((t) => t.slot === own.slot && t.span.start >= own.span.start - SAME_SEC)
      .sort((a, b) => a.span.start - b.span.start)[0]
    if (!next) continue
    const bySec = own.span.end - next.span.start
    if (bySec > OVERLAP_EPS_SEC && (!worst || bySec > worst.bySec)) worst = { cellId: next.cellId, bySec }
  }
  return worst
}

function planFollowingSource(input: ShowLineInput): ShowLinePlan {
  const { cellId, lines } = input
  const mayRetime = input.mayRetime ?? (() => true)
  const order = lines.findIndex((c) => c.id === cellId)
  const span = order >= 0 ? subtitleSpanSec(lines[order]) : null
  if (!span) return { kind: "show", why: "notLaidOut" }
  const others = lines.flatMap((cell, i) => {
    if (i === order || !isVisibleCell(cell)) return []
    const s = subtitleSpanSec(cell)
    return s ? [{ cell, span: s, before: i < order }] : []
  })
  const across = others
    .filter((o) => overlapSec(o.span, span) >= SHOW_OVERLAP_MIN_SEC - SAME_SEC)
    .sort((a, b) => overlapSec(b.span, span) - overlapSec(a.span, span))
  if (across.length === 0) return { kind: "show", why: "free" }

  // Which of them a trim can clear: one before it in the file that runs into
  // its start (and starts well before it, ends within it), or one after it
  // that runs into its end (starts within it, ends well after it). Anything
  // else — a line wholly inside its time, a start that crossed its start —
  // neither drawn choice can fix (DECISIONS 3).
  const trimmable = (o: (typeof across)[number]) =>
    o.before
      ? o.span.start <= span.start - SHOW_FIT_MIN_SEC && o.span.end <= span.end + SAME_SEC
      : o.span.start >= span.start + SAME_SEC && o.span.end >= span.end + SHOW_FIT_MIN_SEC
  const restricted = across.some((o) => !trimmable(o))

  const free = largestFree(span, others.map((o) => o.span))
  const takeOver = free ? fitTakeOver(lines[order], free, others.map((o) => o.cell)) : null
  const fit: ShowChoice | null = free && free.end - free.start >= SHOW_FIT_MIN_SEC - SAME_SEC && mayRetime(cellId)
    ? {
        id: "fit",
        writes: { ...NO_WRITES, retimes: [{ cellId, before: span, after: free }] },
        consequence: { kind: "shorter", fromSec: span.end - span.start, toSec: free.end - free.start, ...(takeOver ? { over: takeOver } : {}) },
      }
    : null
  const reason = { kind: "across" as const, cellIds: across.map((o) => o.cell.id) }
  if (restricted) {
    return fit
      ? { kind: "choose", timing: "dubbing", reason, recorded: false, choices: [fit] }
      : { kind: "over", cellId: across[0].cell.id }
  }
  const oldTime: ShowChoice | null = across.every((o) => mayRetime(o.cell.id))
    ? {
        id: "oldTime",
        writes: {
          ...NO_WRITES,
          retimes: across
            .map((o) => ({
              cellId: o.cell.id,
              before: o.span,
              after: o.before ? { start: o.span.start, end: span.start } : { start: span.end, end: o.span.end },
            }))
            .sort((a, b) => a.before.start - b.before.start),
        },
        consequence: {
          kind: "trims",
          cellIds: [...across].sort((a, b) => a.span.start - b.span.start).map((o) => o.cell.id),
          side: across.every((o) => o.before) ? "end" : across.every((o) => !o.before) ? "start" : "both",
        },
      }
    : null
  const choices = [oldTime, fit].filter((c): c is ShowChoice => c != null)
  // Timings locked, neither retime allowed: it comes back over the line
  // across its time, as when nothing can make room — and is confirmed so.
  if (choices.length === 0) return { kind: "over", cellId: across[0].cell.id }
  return { kind: "choose", timing: "dubbing", reason, recorded: false, choices }
}
