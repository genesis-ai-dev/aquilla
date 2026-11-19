// AQU-2664 review M1: a take's level in the Station, by the one rule
// (lib/audio/take-gain.ts). The volume line edits `ownDb` only, relative to
// the evened level; the preview plays and draws `playDb`.
import { takeGain, type TakeGainFields } from "@/lib/audio/take-gain"
import type { ClipLevel } from "@/lib/audio/mixer"
import { lineAverageDb } from "@/lib/audio/volume-line"
import { clipDb, clipFlat, type ClipMix } from "./edit-list"

export function stationLevelOf(att: TakeGainFields | null | undefined): { correctionDb: number; ownDb: number; playDb: number } {
  const g = takeGain(att)
  return { correctionDb: g.correctionDb, ownDb: g.ownDb, playDb: g.gainDb }
}

/**
 * AQU-2668: what the Station's preview hands the mixer for a clip, or null
 * when it plays as recorded: its stages added up, its fades over the kept
 * part, and (with a line) the line with the correction in each point, which
 * the mixer schedules; `gainDb` is then the line's average over the kept part,
 * the fallback where it can't be scheduled.
 */
export function stationClipLevel(clip: ClipMix): ClipLevel | null {
  if (clipFlat(clip)) return null
  const c = clip.correctionDb ?? 0
  const base: ClipLevel = { gainDb: clipDb(clip), fadeInSec: clip.fadeIn, fadeOutSec: clip.fadeOut, startSec: clip.trimA, endSec: clip.trimB }
  if (!clip.line?.length) return base
  return {
    ...base,
    gainDb: c + lineAverageDb(clip.line, clip.trimA * 1000, clip.trimB * 1000),
    line: clip.line.map((p) => ({ atMs: p.atMs, db: p.db + c })),
  }
}
