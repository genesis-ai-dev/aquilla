// What each file of an episode delivers, and its row's progress figures.
// (COMEANDSEE slice 2, boards 77 B/C; Q84, Oct 22 "Delivers per file")
//
// ONE RULE, three cases that fall out of the C system:
//   - A Dub delivers its own setting: Audio until a lead switches it to Text
//     and audio (Q84). Its recordings are on its own lines, so it counts them.
//   - The Subtitles file of a pair delivers Text. Its recordings are not on it
//     (they are the Dub's), so it never draws or counts audio.
//   - Every other file delivers its language's choice, exactly as before.
//
// Org-level totals (dashboard, plan board, Monday) are unchanged: the server
// already counts an episode's text on the Subtitles file and its recordings on
// the cue file. This only splits them between the two rows of the workspace.
//
// Pure; the worker never reads it.

import { newestDubBySubtitles } from "@/lib/dub/dub-link"
import { isLaneDelivers, type LaneDelivers } from "@/lib/lanes/lane-delivers"
import type { FileStats } from "@/lib/progress/file-summary-progress"
import { isAudioCueFile, type FileReference } from "@/lib/parsers/types"

type DeliversFile = Pick<FileReference, "id" | "name" | "role" | "anchorFileId" | "delivers">

/** What a Dub delivers: its own choice, else Audio (Q84: "a Dub starts audio only"). */
export function dubDelivers(file: Pick<FileReference, "delivers">): LaneDelivers {
  return isLaneDelivers(file.delivers) ? file.delivers : "audio"
}

/** Which role a file plays in an episode pair, if any. */
export function pairRole(
  file: Pick<FileReference, "id" | "role" | "anchorFileId"> | null | undefined,
  files: readonly Pick<FileReference, "id" | "role" | "anchorFileId">[],
): "dub" | "subtitles" | null {
  if (!file) return null
  if (isAudioCueFile(file)) {
    return file.anchorFileId && files.some((f) => f.id === file.anchorFileId) ? "dub" : null
  }
  return files.some((f) => isAudioCueFile(f) && f.anchorFileId === file.id) ? "subtitles" : null
}

/** THE rule: what this file delivers. `language` is its language's choice. */
export function fileDelivers(
  file: DeliversFile | null | undefined,
  files: readonly DeliversFile[],
  language: LaneDelivers | null,
): LaneDelivers | null {
  switch (pairRole(file, files)) {
    case "dub":
      return dubDelivers(file!)
    case "subtitles":
      return "text"
    default:
      return language
  }
}

/** A Subtitles row: its text figures only, never audio. */
function asText(stats: FileStats): FileStats {
  return {
    total: stats.total,
    translated: stats.textTranslated ?? stats.translated,
    validated: stats.textValidated ?? stats.validated,
    ...(stats.aiDrafted != null ? { aiDrafted: stats.aiDrafted } : {}),
    delivers: "text",
  }
}

/**
 * A Dub row from its OWN figures (the files listing's row for the Dub: its
 * text counters, and its takes, which are on its own lines). Shaped the way
 * the row and the Details window read an Audio / Text-and-audio file.
 */
export function dubRowStats(own: FileStats, delivers: LaneDelivers): FileStats {
  const recorded = Math.min(own.recorded ?? 0, own.total)
  const approved = Math.min(own.audioValidated ?? 0, own.total)
  if (delivers === "audio") {
    return { total: own.total, translated: recorded, validated: approved, recorded, audioValidated: approved, delivers }
  }
  if (delivers === "text_and_audio") {
    const textTranslated = Math.min(own.textTranslated ?? own.translated, own.total)
    const textValidated = Math.min(own.textValidated ?? own.validated, own.total)
    return {
      total: own.total,
      // Started / done, as Text and audio reads them. The listing does not say
      // how many lines have BOTH halves, so done is the smaller half: a floor,
      // never more than is really finished.
      translated: Math.max(textTranslated, recorded),
      validated: Math.min(textValidated, approved),
      textTranslated,
      textValidated,
      recorded,
      audioValidated: approved,
      delivers,
    }
  }
  return asText({ ...own, delivers: "text" })
}

/**
 * Re-stamp the rows of every episode pair in a progress map. `own` holds each
 * file's own figures (the files listing, with the Dubs in it). Files that are
 * not in a pair, and `skip` (the open file, whose entry is live), are left as
 * they are. Returns the same map when there is no pair.
 */
export function pairFileProgress(
  progress: ReadonlyMap<string, FileStats>,
  own: ReadonlyMap<string, FileStats>,
  files: readonly DeliversFile[],
  skip?: string | null,
): Map<string, FileStats> {
  const out = new Map(progress)
  for (const [subtitlesId, dub] of newestDubBySubtitles(files)) {
    if (!files.some((f) => f.id === subtitlesId)) continue
    if (subtitlesId !== skip) {
      const sub = own.get(subtitlesId) ?? progress.get(subtitlesId)
      if (sub) out.set(subtitlesId, asText(sub))
    }
    if (dub.id !== skip) {
      const mine = own.get(dub.id)
      if (mine) out.set(dub.id, dubRowStats(mine, dubDelivers(dub)))
      else out.delete(dub.id)
    }
  }
  return out
}
