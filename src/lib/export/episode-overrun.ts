// AQU-2811: the full-episode export without overlapping speech.
//
// The full episode places every take at its line's start time (AQU-2650), and
// where two takes overlap they are summed — right for a dub that has to stay
// in sync with the picture, wrong for a voice-only dub. A translated line is
// often longer than the English it replaces, so its take runs past the next
// line's start and the two are heard at once (Living on the Edge, Arabic,
// 2026-12-01: "a couple voices speaking over each other").
//
// "Don't overlap" keeps every line at its own time UNLESS the line before it is
// still speaking; then it starts a short pause after that take ends. The push
// only carries forward as far as it has to: the next natural gap in the
// episode absorbs it, and every line after that is back at its own time.

import type { AsHeardList } from "@/lib/export/as-heard/list"

/** Pause left between a long take and the line it pushed later. */
export const OVERRUN_GAP_SEC = 0.2

/** How the full-episode export places lines. */
export type EpisodeLayout = "no-overlap" | "timed"

export const EPISODE_LAYOUTS: readonly EpisodeLayout[] = ["timed", "no-overlap"]

/**
 * Start times with no take starting under the one before it.
 *
 * Returns the clips in time order (ties keep their input order). A clip that
 * doesn't need moving is returned as the same object.
 */
export function pushOverruns<T extends { startSec: number; pcm: Float32Array }>(
  clips: readonly T[],
  rate: number,
  gapSec: number = OVERRUN_GAP_SEC,
): T[] {
  const ordered = clips
    .map((clip, index) => ({ clip, index }))
    .sort((a, b) => a.clip.startSec - b.clip.startSec || a.index - b.index)
    .map(({ clip }) => clip)
  let prevEnd = Number.NEGATIVE_INFINITY
  return ordered.map((clip) => {
    const startSec = clip.startSec >= prevEnd ? clip.startSec : prevEnd + gapSec
    prevEnd = startSec + clip.pcm.length / rate
    return startSec === clip.startSec ? clip : { ...clip, startSec }
  })
}

/**
 * The same push on the as-heard list the full episode is written from
 * (AQU-2650 moved Full episode onto the as-heard engine): every clip that
 * starts while the one before it still sounds starts `gapSec` after it ends,
 * and moves whole (its end with it). A withheld clip (silence in place) moves
 * with its line but never pushes the next one. Each line moves with its first
 * clip, and the list's length grows to its last clip's end.
 */
export function pushListOverruns(list: AsHeardList, gapSec: number = OVERRUN_GAP_SEC): AsHeardList {
  const moved = new Map<string, number>()
  let prevEnd = Number.NEGATIVE_INFINITY
  const clips = list.clips
    .map((clip, index) => ({ clip, index }))
    .sort((a, b) => a.clip.startSec - b.clip.startSec || a.index - b.index)
    .map(({ clip }) => {
      const startSec = clip.startSec >= prevEnd ? clip.startSec : prevEnd + gapSec
      const shift = startSec - clip.startSec
      if (!moved.has(clip.cellId)) moved.set(clip.cellId, shift)
      const out = shift === 0 ? clip : { ...clip, startSec, endSec: clip.endSec + shift }
      if (!clip.withheld) prevEnd = Math.max(prevEnd, out.endSec)
      return out
    })
  if (![...moved.values()].some((s) => s !== 0)) return list
  const lines = list.lines.map((line) => {
    const shift = moved.get(line.cellId) ?? 0
    return shift === 0 || line.startSec == null
      ? line
      : { ...line, startSec: line.startSec + shift, endSec: line.endSec == null ? null : line.endSec + shift }
  })
  const totalSec = clips.reduce((m, c) => Math.max(m, c.endSec), list.totalSec)
  return { ...list, clips, lines, totalSec }
}
