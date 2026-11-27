// AQU-1758 (Sam, Oct 29): what picking a chapter in the chapter picker does to
// playback on a book.
//
// Playing (Play all, or a line playing on its way): playback jumps to the
// chapter picked and keeps playing, from its first line, in either timing —
// the same start Play all makes when it carries on into the next chapter. A
// chapter with nothing to play cannot carry it on, so playback stops there.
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
// Paused on another chapter: that playback ends, as it always has, and the
// timeline shows the chapter picked. Picking the chapter that is playing, or
// picking with nothing playing on this file, only shows it.
//
// Scrolling the table onto another chapter is not a pick. It names the chapter
// on screen and nothing more: a paused playback waits to be resumed where it
// was, and the timeline stays on its chapter meanwhile. A row of another
// chapter clicked is a pick of its own kind (`rowEndsPlayback`).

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
 * Play all carries on into the next chapter: a run of one chapter of this
 * file played out (`ctx`, from play-queue's `onQueueRanOut`), so the next
 * chapter with anything to play starts from its first line. Returns that
 * chapter, or null when there is none and playback ends. A run that already
 * holds the later chapters plays them itself: starting the next chapter here
 * would begin it again after the book had finished.
 */
export function carryPlayAllOn(
  run: { chapters: readonly TimelineChapter[]; cells: readonly CellData[] },
  ctx: PlayContext,
  /** "Skip lines with nothing to play". */
  skipSilent: boolean,
): TimelineChapter | null {
  // Sam, Nov 12: never a run of chosen lines ("Play selected"), on their own
  // (`snapshot`) or over their file's list (`only`).
  if (ctx.snapshot || ctx.only) return null
  const played = chapterOfCell(run.chapters, ctx.cells[0]?.id)
  if (!played) return null
  const last = chapterOfCell(run.chapters, ctx.cells[ctx.cells.length - 1]?.id)
  if (last && last.key !== played.key) return null
  const next = nextChapterForPlayAll({ chapters: run.chapters, lines: run.cells, playedKey: played.key, skipSilent })
  if (!next) return null
  // After the queue's own bookkeeping for the run that ended.
  queueMicrotask(() => startQueue({ ...ctx, cells: scopeCells(run.cells, next) }, 0))
  return next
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
