// What each file delivers, and its row's progress figures.
//
// ONE RULE (question 276, Sam, Dec 10): a file delivers its own Delivers when
// it has one, else its language's — the same way a project overrides its
// organization's defaults. No file kind is special.
//
// Each anchored episode's two rows (COMEANDSEE slice 2, board 77 B) also show
// only their own lines' figures (`pairFileProgress`).
//
// The rule itself is `effectiveDelivers` (src/lib/lanes/lane-delivers.ts),
// shared with the dashboard, the plan board, Monday and assignments; this only
// shapes the workspace's rows.
//
// Pure; the worker never reads it.

import { newestDubBySubtitles } from "@/lib/dub/dub-link"
import { effectiveDelivers, isLaneDelivers, type LaneDelivers } from "@/lib/lanes/lane-delivers"
import type { FileStats } from "@/lib/progress/file-summary-progress"
import type { FileReference } from "@/lib/parsers/types"

type DeliversFile = Pick<FileReference, "id" | "name" | "role" | "anchorFileId" | "delivers">

/** The file's own Delivers, or null when it follows its language. */
export function ownDelivers(file: Pick<FileReference, "delivers"> | null | undefined): LaneDelivers | null {
  return isLaneDelivers(file?.delivers) ? file.delivers : null
}

/** THE rule (`effectiveDelivers`): what this file delivers. `language` is its language's choice. */
export function fileDelivers(
  file: Pick<FileReference, "delivers"> | null | undefined,
  language: LaneDelivers | null,
): LaneDelivers | null {
  return effectiveDelivers(file?.delivers, language)
}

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
 * Details window read a Text / Audio / Text-and-audio file.
 */
export function ownRowStats(own: FileStats, delivers: LaneDelivers): FileStats {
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
 * they are. `language` is the language's Delivers; each file of the pair
 * counts by its own Delivers over it (question 276). Absent, the language's
 * is read off the Subtitles file's row.
 */
export function pairFileProgress(
  progress: ReadonlyMap<string, FileStats>,
  own: ReadonlyMap<string, FileStats>,
  files: readonly DeliversFile[],
  skip?: string | null,
  language?: LaneDelivers | null,
): Map<string, FileStats> {
  const out = new Map(progress)
  for (const [subtitlesId, dub] of newestDubBySubtitles(files)) {
    const subtitles = files.find((f) => f.id === subtitlesId)
    if (!subtitles) continue
    // Each file's own lines' figures, by what it delivers: the plan's row for
    // an anchored Subtitles file also holds its cue file's recordings (the
    // server counts them across both, for older data), which are the cue
    // file's row's, not this one's.
    const lang = language !== undefined
      ? language
      : progress.get(subtitlesId)?.delivers ?? own.get(subtitlesId)?.delivers ?? null
    if (subtitlesId !== skip) {
      const mine = own.get(subtitlesId)
      const delivers = fileDelivers(subtitles, lang)
      if (mine && delivers) out.set(subtitlesId, ownRowStats(mine, delivers))
    }
    if (dub.id !== skip) {
      const mine = own.get(dub.id)
      const delivers = ownDelivers(dub) ?? progress.get(dub.id)?.delivers ?? mine?.delivers ?? lang
      if (mine && isLaneDelivers(delivers)) out.set(dub.id, ownRowStats(mine, delivers))
      else if (!mine) out.delete(dub.id)
    }
  }
  return out
}

/**
 * Re-shape the row of every file with a Delivers of its own (question 276)
 * from its own figures (`own`, the files listing), by that Delivers. Rows
 * already shaped that way, files without figures, and `skip` (the open file,
 * whose entry is live) are left as they are.
 */
export function ownDeliversFileProgress(
  progress: ReadonlyMap<string, FileStats>,
  own: ReadonlyMap<string, FileStats>,
  files: readonly Pick<FileReference, "id" | "delivers">[],
  skip?: string | null,
): Map<string, FileStats> {
  const out = new Map(progress)
  for (const file of files) {
    const delivers = ownDelivers(file)
    if (!delivers || file.id === skip || out.get(file.id)?.delivers === delivers) continue
    const mine = own.get(file.id)
    if (mine) out.set(file.id, ownRowStats(mine, delivers))
  }
  return out
}
