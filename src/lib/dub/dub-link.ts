// The Dub file and its Subtitles file, as the file list sees them.
// (COMEANDSEE slice 1, Media Redesign boards 76–83)
//
// An episode's dub cue file (`role: "audio-cues"`, anchored to its subtitle
// file) is listed as its own file, the Dub. The link between the two is the
// anchor the cue file has always carried; nothing new is stored. This module
// reads that link for the two places that show it: the small mark after each
// name in the file list (board 77, Q87), and the Dub's borrowed folder (it
// sits with its Subtitles file).
//
// The film belongs to the EPISODE and is stored on the Subtitles file
// (slice 2; board 83's note: "the film is linked once per episode and both
// files play against it"). A Dub shows its Subtitles file's film, and every
// film control on a Dub writes the Subtitles file (`filmOwnerId`), so a film
// is never stored on a Dub — an unlink + Undo on the Dub restores the
// Subtitles file's film (the Nov 30 review).

import { isAudioCueFile, isHiddenTimelineFile, type FileReference } from "@/lib/parsers/types"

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
 * The Dub as the workspace shows it: in its Subtitles file's folder unless it
 * has its own, and playing its Subtitles file's film. Display only — the
 * stored row is unchanged; moving the Dub writes the Dub as for any file, and
 * the film controls write the film's owner (`filmOwnerId`), never the Dub.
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
    const folder = !f.corpusMarker && subtitles.corpusMarker ? subtitles.corpusMarker : null
    const film = (subtitles.coreMediaUrl ?? null) !== (f.coreMediaUrl ?? null) ? (subtitles.coreMediaUrl ?? null) : undefined
    if (folder === null && film === undefined) return f
    changed = true
    return {
      ...f,
      ...(folder !== null ? { corpusMarker: folder } : {}),
      ...(film !== undefined ? { coreMediaUrl: film } : {}),
    }
  })
  return changed ? out : files
}

/**
 * The file whose film a film control on `fileId` reads and writes: a Dub's
 * Subtitles file (when it is in the project), else the file itself.
 */
export function filmOwnerId(
  fileId: string,
  files: readonly Pick<FileReference, "id" | "role" | "anchorFileId">[],
): string {
  const file = files.find((f) => f.id === fileId)
  if (!file || !isAudioCueFile(file) || !file.anchorFileId) return fileId
  return files.some((f) => f.id === file.anchorFileId) ? file.anchorFileId : fileId
}

/** One file in the "Line up with another file on the same film" chooser (board 79 B). */
export interface LineUpCandidate {
  id: string
  name: string
  cellCount: number
  /** Plays the same film as the Dub. */
  sameFilm: boolean
  /** Can be picked: today, only the Dub's own Subtitles file (re-anchoring is an open call). */
  pickable: boolean
}

/**
 * The files a Dub could be lined up with: every ordinary file (no Dub, no hidden companion), its
 * own Subtitles file first. "Same film" compares the stored films (the Dub's
 * is its Subtitles file's, `withDubDefaults`).
 */
export function lineUpCandidates(
  dub: Pick<FileReference, "id" | "anchorFileId" | "coreMediaUrl">,
  files: readonly Pick<FileReference, "id" | "name" | "role" | "cellCount" | "coreMediaUrl">[],
): LineUpCandidate[] {
  const film = dub.coreMediaUrl ?? null
  const out: LineUpCandidate[] = []
  for (const f of files) {
    if (f.id === dub.id || isHiddenTimelineFile(f)) continue
    const own = f.id === dub.anchorFileId
    const sameFilm = own || (film !== null && (f.coreMediaUrl ?? null) === film)
    out.push({ id: f.id, name: f.name, cellCount: f.cellCount, sameFilm, pickable: own })
  }
  return out.sort((a, b) => Number(b.pickable) - Number(a.pickable) || Number(b.sameFilm) - Number(a.sameFilm))
}

/** The name a newly imported Dub gets: "<subtitle file> · Dub" (board 77). */
export function dubFileName(subtitlesName: string): string {
  return `${subtitlesName} · Dub`
}

/** A film's length as the line-up chooser says it: "42:06", "1:02:03". */
export function formatFilmLength(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`
}
