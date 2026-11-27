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
  hasAnyPlayableAudio,
  startQueue,
  stopQueue,
  type PlayContext,
  type QueueState,
  type RanOut,
} from "@/lib/audio/play-queue"
import { chapterOfCell, nextPlayableChapter, scopeCells, type TimelineChapter } from "./sequence-timeline"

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
}: {
  chapters: readonly TimelineChapter[]
  /** The lines the book's timeline may draw, before any chapter. */
  lines: readonly CellData[]
  pickedKey: string
  /** The chapter playback is on in this file, or null. */
  playingKey: string | null
  queueKind: QueueState["kind"]
}): ChapterPickPlan {
  if (!playingKey || playingKey === pickedKey) return { kind: "show" }
  if (queueKind !== "playing" && queueKind !== "loading") return { kind: "stop" }
  const chapter = chapters.find((c) => c.key === pickedKey)
  if (!chapter || !hasAnyPlayableAudio(scopeCells(lines, chapter))) return { kind: "stop" }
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
export function carryPlayAllOn(book: OpenBook | null, ctx: PlayContext, ran: RanOut): TimelineChapter | null {
  // Split into milestones plays the page on screen and stops. The arrows
  // turn the page; starting the next milestone here would play lines the
  // timeline is no longer drawing.
  if (!book || ctx.snapshot || book.oneMilestone) return null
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
  const next = nextPlayableChapter(book.chapters, played.key, (chapter) => hasAnyPlayableAudio(linesOf(chapter)))
  if (!next) return null
  // After the queue's own bookkeeping for the run that ended.
  queueMicrotask(() => startQueue({ ...ctx, cells: linesOf(next) }, 0, false, ran.playing))
  return next
}
