// AQU-1758 (Sam, Oct 29): what picking a chapter in the chapter picker does to
// playback on a book.
//
// Playing (Play all, or a line playing on its way): playback jumps to the
// chapter picked and keeps playing, from its first line, in either timing —
// the same start Play all makes when it carries on into the next chapter. A
// chapter with nothing to play cannot carry it on, so playback stops there.
//
// Question 59 (Sam): "nothing to play" follows "Skip lines with nothing to
// play". On, a chapter nobody has recorded has nothing to play: the picker
// stops there and Play all steps over it. Off, following the recordings, its
// lines play in silence for their time, as a silent line inside a chapter
// does, so the picker goes there and Play all goes on into it. Following the
// source the queue never plays a silent line, so such a chapter has nothing
// to play either way. Both ask play-queue's `hasAnyPlayableAudio` with its
// `playsSilentLines` (the setting and the queue's timing), the same question
// the Play button asks.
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
  hasAnyPlayableAudio,
  playsSilentLines,
  startQueue,
  stopQueue,
  type PlayContext,
  type QueueState,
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
  skipSilent,
}: {
  chapters: readonly TimelineChapter[]
  /** The lines the book's timeline may draw, before any chapter. */
  lines: readonly CellData[]
  pickedKey: string
  /** The chapter playback is on in this file, or null. */
  playingKey: string | null
  queueKind: QueueState["kind"]
  /** "Skip lines with nothing to play". */
  skipSilent: boolean
}): ChapterPickPlan {
  if (!playingKey || playingKey === pickedKey) return { kind: "show" }
  if (queueKind !== "playing" && queueKind !== "loading") return { kind: "stop" }
  const chapter = chapters.find((c) => c.key === pickedKey)
  if (!chapter || !hasAnyPlayableAudio(scopeCells(lines, chapter), playsSilentLines(skipSilent, getQueueTimingMode()))) {
    return { kind: "stop" }
  }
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
  if (ctx.snapshot) return null
  const played = chapterOfCell(run.chapters, ctx.cells[0]?.id)
  if (!played) return null
  const last = chapterOfCell(run.chapters, ctx.cells[ctx.cells.length - 1]?.id)
  if (last && last.key !== played.key) return null
  const playsSilent = playsSilentLines(skipSilent, getQueueTimingMode())
  const next = nextPlayableChapter(run.chapters, played.key, (chapter) =>
    hasAnyPlayableAudio(scopeCells(run.cells, chapter), playsSilent))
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
