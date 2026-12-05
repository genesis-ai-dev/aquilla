// AQU-1758 (Sam, Oct 29): what picking a chapter in the chapter picker does to
// playback on a book.
//
// The timeline lays out the whole book, every chapter on one clock (dev's
// whole-book timeline), and Play all plays that whole book: a run carries
// itself from one chapter into the next.
//
// Playing (Play all, or a line playing on its way): playback jumps to the
// chapter picked and keeps playing, from its first line, in either timing —
// the whole book from there, on the same clock the timeline draws. A chapter
// with nothing to play cannot carry it on, so playback stops there.
// (AQU-2253: following the recordings, a linked film behind a chapter's lines
// is something to play for a pick, as for the strip's Play. Nov 12: a pick
// asks the queue's own answer, `linesPlaybackStopsAt`, so with "Skip lines
// with nothing to play" off a chapter nobody has recorded is played through
// in silence, as Play plays it.)
//
// Question 59 (Sam): "nothing to play" follows "Skip lines with nothing to
// play". On, a chapter nobody has recorded has nothing to play: the picker
// stops there and Play all steps over it. Off, following the recordings, its
// lines play in silence for their time, as a silent line inside a chapter
// does, so the picker goes there and Play all goes on into it. Following the
// source the queue never plays a silent line, so such a chapter has nothing
// to play either way. The picker asks play-queue's `linesPlaybackStopsAt`,
// the question the Play button asks; Play all's move asks
// `nextChapterForPlayAll`, which goes by the same `playsSilentLines`.
//
// Paused on another chapter: that playback ends, as it always has. Picking
// the chapter that is playing, or picking with nothing playing on this file,
// changes nothing but the chapter named.
//
// Scrolling the table onto another chapter is not a pick. It names the chapter
// on screen and nothing more: a paused playback waits to be resumed where it
// was. A row of another chapter clicked is a pick of its own kind
// (`rowEndsPlayback`).

import type { CellData } from "@/hooks/useCells"
import {
  getQueueTimingMode,
  linesHaveAnythingOfTheirOwnToPlay,
  linesPlaybackStopsAt,
  playsSilentLines,
  queuePlaybackAsk,
  startQueue,
  stopQueue,
  type PlayContext,
  type PlaybackAsk,
  type QueueState,
  type RanOut,
} from "@/lib/audio/play-queue"
import { chapterOfCell, nextPlayableChapter, scopeCells, type TimelineChapter } from "./sequence-timeline"

/**
 * AQU-2253 (review 2, Nov 9): where Play all goes when a run of one chapter
 * plays out (ProjectWorkspace's `onQueueRanOut`, through `carryPlayAllOn`):
 * the next chapter with something of its OWN to play, a take or an original,
 * or null, and Play all ends there. A linked film behind a chapter does not
 * count here: this move is made only by a run that does not already hold the
 * later chapters (a run of the whole-book timeline plays them itself), one on
 * its own clock from 0:00, where the film behind a chapter nobody has
 * recorded is only the film's opening again. (A chapter picked by hand counts
 * the film, `planChapterPick`; play-queue's "anything to play" questions say
 * which caller asks which and why.)
 *
 * Question 59 (Sam): with "Skip lines with nothing to play" off
 * (`skipSilent` false), following the recordings, a chapter's lines with
 * nothing to hear play in silence for their time, so Play all goes on into a
 * chapter nobody has recorded too (the film still not counted). Absent, the
 * setting is on.
 */
export function nextChapterForPlayAll({
  chapters,
  lines,
  playedKey,
  skipSilent = true,
}: {
  chapters: readonly TimelineChapter[]
  /** The lines the book's timeline may draw, before any chapter. */
  lines: readonly CellData[]
  /** The chapter whose run just played out. */
  playedKey: string
  /** "Skip lines with nothing to play". */
  skipSilent?: boolean
}): TimelineChapter | null {
  const playsSilent = playsSilentLines(skipSilent, getQueueTimingMode())
  return nextPlayableChapter(chapters, playedKey, (chapter) => {
    const cells = scopeCells(lines, chapter)
    if (linesHaveAnythingOfTheirOwnToPlay(cells)) return true
    return playsSilent && linesPlaybackStopsAt(cells, { ...queuePlaybackAsk(), film: null, skipSilent: false }).size > 0
  })
}

export type ChapterPickPlan =
  | { kind: "show" }
  | { kind: "stop" }
  | { kind: "play"; chapter: TimelineChapter }

export function planChapterPick({
  chapters,
  lines,
  pickedKey,
  playingKey,
  queueKind,
  ask,
}: {
  chapters: readonly TimelineChapter[]
  /** The lines the book's timeline may draw, before any chapter. */
  lines: readonly CellData[]
  pickedKey: string
  /** The chapter playback is on in this file, or null. */
  playingKey: string | null
  queueKind: QueueState["kind"]
  /** What the queue's answer turns on (its timing, tracks, film, Skip). */
  ask: PlaybackAsk
}): ChapterPickPlan {
  if (!playingKey || playingKey === pickedKey) return { kind: "show" }
  if (queueKind !== "playing" && queueKind !== "loading") return { kind: "stop" }
  const chapter = chapters.find((c) => c.key === pickedKey)
  // AQU-2253 (review 2, Nov 9): a pick is someone asking for that chapter, so
  // it asks what pressing Play on it asks: the lines the queue stops at
  // (a take, an original, a linked film behind them, or, with Skip off, any
  // line). Play all's own move asks for the chapter's own.
  if (!chapter || linesPlaybackStopsAt(scopeCells(lines, chapter), ask).size === 0) return { kind: "stop" }
  return { kind: "play", chapter }
}

/** Carry the plan out. True when playback goes to the chapter picked. */
export function applyChapterPick(
  plan: ChapterPickPlan,
  run: { lines: readonly CellData[]; projectId: string | undefined; session: PlayContext["session"] | null | undefined },
): boolean {
  if (plan.kind === "show") return false
  if (plan.kind === "play" && run.projectId && run.session) {
    // The timeline is the whole book, so the run is the whole book too.
    // Starting at this chapter's first line keeps the playhead on the same
    // seconds the timeline drew.
    const firstId = scopeCells(run.lines, plan.chapter)[0]?.id
    const at = firstId == null ? -1 : run.lines.findIndex((cell) => cell.id === firstId)
    startQueue(
      { cells: [...run.lines], projectId: run.projectId, session: run.session },
      at < 0 ? 0 : at,
    )
    return true
  }
  stopQueue()
  return false
}

/**
 * A row of another chapter clicked — it points the timeline at its line —
 * while playback is paused on this file: that playback ends, as a pick ends
 * it, so the timeline can show the row's chapter. A row of the chapter
 * playing, or a click while playback plays, leaves playback alone.
 */
export function rowEndsPlayback({
  rowKey,
  playingKey,
  queueKind,
}: {
  rowKey: string
  /** The chapter playback is on in this file, or null. */
  playingKey: string | null
  queueKind: QueueState["kind"]
}): boolean {
  return playingKey != null && rowKey !== playingKey && queueKind === "paused"
}

/** The book open in the workspace: its id, its chapters and the lines its
 *  timeline may draw, before any chapter. */
export interface OpenBook {
  fileId: string | null
  chapters: readonly TimelineChapter[]
  cells: readonly CellData[]
  /** Split into milestones: a pick plays that milestone, and the run stops there. */
  oneMilestone?: boolean
}

/**
 * AQU-1758: Play all carries on into the next chapter. A run of the whole
 * book plays every chapter itself, and is never carried on (dev's guard
 * below). When a run of only ONE chapter of the book that is open plays out,
 * the next chapter with anything to play starts — or, when the run was paused
 * and its lines left all went (hidden or removed), opens paused on its first
 * line, so Space carries on from there (AQU-2503, fourth review, finding 10:
 * the rule a playing run follows). Returns the chapter it carries on into, or
 * null.
 *
 * AQU-2503 (browser pass, Nov 10, 11b and 11d): only a run of the book that
 * is open. While another file opens, the workspace still has the book's
 * chapters to hand for a moment; a run of the book that ended then started
 * its next chapter, which played for a fifth of a second before the new
 * file's timing stopped it, and left an error on the strip.
 */
export function carryPlayAllOn(
  book: OpenBook | null,
  ctx: PlayContext,
  ran: RanOut,
  /** Question 59: "Skip lines with nothing to play" (absent: on). */
  skipSilent = true,
): TimelineChapter | null {
  // Split into milestones plays the page on screen and stops. The arrows
  // turn the page; starting the next milestone here would play lines the
  // timeline is no longer drawing.
  // Sam, Nov 12: nor a run of chosen lines ("Play selected").
  if (!book || ctx.snapshot || ctx.only || book.oneMilestone) return null
  const first = ctx.cells[0]
  if (!first || first.fileId !== book.fileId) return null
  const played = chapterOfCell(book.chapters, first.id)
  if (!played) return null
  // A run that already holds the later chapters plays them itself (the
  // timeline, and Play all with it, is the whole book). Starting the next
  // chapter here would begin it again after the book had finished.
  const last = chapterOfCell(book.chapters, ctx.cells[ctx.cells.length - 1]?.id)
  if (last && last.key !== played.key) return null
  const linesOf = (chapter: TimelineChapter) => scopeCells(book.cells, chapter)
  // AQU-2253 (review 2, Nov 9): the next chapter with a take or an original
  // of its own; one only a linked film could play ends Play all here.
  const next = nextChapterForPlayAll({ chapters: book.chapters, lines: book.cells, playedKey: played.key, skipSilent })
  if (!next) return null
  // After the queue's own bookkeeping for the run that ended.
  queueMicrotask(() => startQueue({ ...ctx, cells: linesOf(next) }, 0, false, ran.playing))
  return next
}
