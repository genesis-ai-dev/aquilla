// The Dub file and its Subtitles file, as the file list sees them.
// (COMEANDSEE slice 1, Media Redesign boards 76–83)
//
// An episode's dub cue file (`role: "audio-cues"`, anchored to its subtitle
// file) is listed as its own file, the Dub. The link between the two is the
// anchor the cue file has always carried; nothing new is stored. This module
// reads that link for the two places that show it: the small mark after each
// name in the file list (board 77, Q87), and the Dub's borrowed folder and film
// (it sits with its Subtitles file and plays against the same film).

import { isAudioCueFile, type FileReference } from "@/lib/parsers/types"

export type FileLinkDirection = "to" | "from"

export interface FileLink {
  /** "to" on the Subtitles file (it links to the Dub); "from" on the Dub. */
  direction: FileLinkDirection
  /** The other file's name, for the tooltip. */
  otherName: string
}

type LinkableFile = Pick<FileReference, "id" | "name" | "role" | "anchorFileId">

/**
 * The newest Dub per Subtitles file. Normally there is one; a replace whose
 * delete leg failed can leave two, and the greatest id (UUIDv7, so the newest)
 * is the one the workspace reads — the same rule as `audioCueSibling`.
 */
export function newestDubBySubtitles<F extends LinkableFile>(files: readonly F[]): Map<string, F> {
  const out = new Map<string, F>()
  for (const f of files) {
    if (!isAudioCueFile(f) || !f.anchorFileId) continue
    const held = out.get(f.anchorFileId)
    if (!held || f.id > held.id) out.set(f.anchorFileId, f)
  }
  return out
}

/**
 * file id → its link mark. A file gets a mark only when the file on the other
 * end is in the same list, so a mark never names a file you cannot see.
 */
export function buildFileLinks(files: readonly LinkableFile[]): Map<string, FileLink> {
  const byId = new Map(files.map((f) => [f.id, f]))
  const out = new Map<string, FileLink>()
  for (const [subtitlesId, dub] of newestDubBySubtitles(files)) {
    const subtitles = byId.get(subtitlesId)
    if (!subtitles) continue
    out.set(subtitles.id, { direction: "to", otherName: dub.name })
    out.set(dub.id, { direction: "from", otherName: subtitles.name })
  }
  return out
}

/**
 * The Dub as the workspace shows it: in its Subtitles file's folder and
 * playing its Subtitles file's film, unless it has its own. Display only — the
 * stored row is unchanged, so moving the Dub or linking it a film of its own
 * writes to the Dub as it would for any file.
 *
 * Returns the same array when nothing needs filling, so the workspace's memo
 * chain keeps its identities.
 */
export function withDubDefaults<F extends Pick<FileReference, "id" | "role" | "anchorFileId" | "corpusMarker" | "coreMediaUrl">>(
  files: F[],
): F[] {
  const byId = new Map(files.map((f) => [f.id, f]))
  let changed = false
  const out = files.map((f) => {
    if (!isAudioCueFile(f) || !f.anchorFileId) return f
    const subtitles = byId.get(f.anchorFileId)
    if (!subtitles) return f
    const corpusMarker = f.corpusMarker || subtitles.corpusMarker
    const coreMediaUrl = f.coreMediaUrl || subtitles.coreMediaUrl
    if (corpusMarker === f.corpusMarker && coreMediaUrl === f.coreMediaUrl) return f
    changed = true
    return {
      ...f,
      ...(corpusMarker ? { corpusMarker } : {}),
      ...(coreMediaUrl ? { coreMediaUrl } : {}),
    }
  })
  return changed ? out : files
}

/** The name a newly imported Dub gets: "<subtitle file> · Dub" (board 77). */
export function dubFileName(subtitlesName: string): string {
  return `${subtitlesName} · Dub`
}
