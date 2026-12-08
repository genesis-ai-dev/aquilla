// What each file of an episode delivers, and its row's progress figures.
// (COMEANDSEE slice 2, boards 77 B/C; Q84, Oct 22 "Delivers per file")
//
// Every file delivers its language's choice (Sam, Dec 8: Delivers is set per
// language only); no file has a setting of its own.
//
// Org-level totals (dashboard, plan board, Monday) are unchanged: the server
// already counts an episode's text on the Subtitles file and its recordings on
// the cue file. This only splits them between the two rows of the workspace.
//
// Pure; the worker never reads it.

import { newestDubBySubtitles } from "@/lib/dub/dub-link"
import { isLaneDelivers, type LaneDelivers } from "@/lib/lanes/lane-delivers"
import type { FileStats } from "@/lib/progress/file-summary-progress"
import type { FileReference } from "@/lib/parsers/types"

type DeliversFile = Pick<FileReference, "id" | "name" | "role" | "anchorFileId">

/** A Text row from a file's own figures: its text figures only. */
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
 * A row from a file's OWN figures (the files listing's row for it: its text
 * counters, and the takes on its own lines). Shaped the way the row and the
 * Details window read a Text / Audio / Text-and-audio file, by its
 * language's choice.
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
    // Each file's own lines' figures, by what its language delivers: the
    // plan's row for an anchored Subtitles file also holds its cue file's
    // recordings (the server counts them across both, for older data), which
    // are the cue file's row's, not this one's.
    const language = progress.get(subtitlesId)?.delivers ?? own.get(subtitlesId)?.delivers
    if (subtitlesId !== skip) {
      const mine = own.get(subtitlesId)
      if (mine && isLaneDelivers(language)) out.set(subtitlesId, dubRowStats(mine, language))
    }
    if (dub.id !== skip) {
      const mine = own.get(dub.id)
      const delivers = progress.get(dub.id)?.delivers ?? mine?.delivers ?? language
      if (mine && isLaneDelivers(delivers)) out.set(dub.id, dubRowStats(mine, delivers))
      else if (!mine) out.delete(dub.id)
    }
  }
  return out
}
