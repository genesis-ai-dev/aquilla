// The Dub file and its Subtitles file, as the file list sees them.
// (COMEANDSEE slice 1, Media Redesign boards 76–83)
//
// An episode's dub cue file (`role: "audio-cues"`, anchored to its subtitle
// file) is listed as its own file, the Dub. The link between the two is the
// anchor the cue file has always carried; nothing new is stored. This module
// reads that link for the small mark after each name in the file list
// (board 77, Q87). The Dub files and sorts like any file.
//
// The film belongs to the EPISODE and is stored on the Subtitles file
// (slice 2; board 83's note: "the film is linked once per episode and both
// files play against it"). A Dub shows its Subtitles file's film, and every
// film control on a Dub writes the Subtitles file (`filmOwnerId`), so a film
// is never stored on a Dub — an unlink + Undo on the Dub restores the
// Subtitles file's film (the Nov 30 review).

import { isAudioCueFile, isListedFile, type FileReference } from "@/lib/parsers/types"
import { audioIdSeededWith } from "../../../db/shared/audio-id"

export type FileLinkDirection = "to" | "from"

export interface FileLink {
  /** "to" on the Subtitles file (it links to the Dub); "from" on the Dub. */
  direction: FileLinkDirection
  /** The other file's name, for the tooltip. */
  otherName: string
}

type LinkableFile = Pick<FileReference, "id" | "name" | "role" | "anchorFileId"> & Pick<Partial<FileReference>, "references">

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
  // A file a person gave a reference (References panel, Line up) is marked the
  // same way: ← on the file that refers, → on the file it refers to (Sam,
  // Dec 9). The first reference in the list names the pair.
  for (const f of files) {
    if (!isListedFile(f)) continue
    const other = (f.references ?? []).map((id) => byId.get(id)).find((o) => o && o.id !== f.id && isListedFile(o))
    if (!other) continue
    if (!out.has(f.id)) out.set(f.id, { direction: "from", otherName: other.name })
    if (!out.has(other.id)) out.set(other.id, { direction: "to", otherName: f.name })
  }
  return out
}

/**
 * An anchored cue file (older imports) plays its Subtitles file's film. Display
 * only — the stored row is unchanged, and the film controls write the film's
 * owner (`filmOwnerId`). It files and sorts like any file: no borrowed folder.
 *
 * Returns the same array when nothing needs filling, so the workspace's memo
 * chain keeps its identities.
 */
export function withDubDefaults<F extends Pick<FileReference, "id" | "role" | "anchorFileId" | "coreMediaUrl">>(
  files: F[],
): F[] {
  const byId = new Map(files.map((f) => [f.id, f]))
  let changed = false
  const out = files.map((f) => {
    if (!isAudioCueFile(f) || !f.anchorFileId) return f
    const subtitles = byId.get(f.anchorFileId)
    if (!subtitles || (subtitles.coreMediaUrl ?? null) === (f.coreMediaUrl ?? null)) return f
    changed = true
    return { ...f, coreMediaUrl: subtitles.coreMediaUrl ?? null }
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

/**
 * The file a film shown on `fileId` is FETCHED from. An uploaded film is stored
 * under the file it was uploaded to, and its address names that file (its audio
 * id is seeded with the file id), so two files can link one stored film: an
 * episode import uploads the film once and links both files to it (review,
 * Dec 8). A stream address, or a film stored under no other file here, is
 * fetched from the film's owner (`filmOwnerId`).
 */
export function filmStoredUnder(
  fileId: string,
  files: readonly Pick<FileReference, "id" | "role" | "anchorFileId" | "coreMediaUrl">[],
): string {
  const owner = filmOwnerId(fileId, files)
  const url = files.find((f) => f.id === owner)?.coreMediaUrl ?? ""
  const m = /^frontier-audio:\/\/(.+)\.[^.]+$/.exec(url)
  if (!m) return owner
  const stored = files.find((f) => f.id !== owner && audioIdSeededWith(m[1], f.id))
  return stored ? stored.id : owner
}

/** One file in the "Line up with another file" chooser (board 79 B). */
export interface LineUpCandidate {
  id: string
  name: string
  cellCount: number
  /** Plays the same film as the open file. */
  sameFilm: boolean
  /** Already one of the open file's references. */
  referenced: boolean
}

/**
 * Every other listed file the open file can line up with (Sam, Dec 8: any
 * file, any reference). Its references first, then the same film, then the
 * rest; picking one that is not a reference yet adds it.
 */
export function lineUpCandidates(
  open: Pick<FileReference, "id" | "coreMediaUrl" | "references">,
  files: readonly Pick<FileReference, "id" | "name" | "role" | "cellCount" | "coreMediaUrl">[],
): LineUpCandidate[] {
  const film = open.coreMediaUrl ?? null
  const refs = open.references ?? []
  const out: LineUpCandidate[] = []
  for (const f of files) {
    if (f.id === open.id || !isListedFile(f)) continue
    const sameFilm = film !== null && (f.coreMediaUrl ?? null) === film
    out.push({ id: f.id, name: f.name, cellCount: f.cellCount, sameFilm, referenced: refs.includes(f.id) })
  }
  return out.sort((a, b) => Number(b.referenced) - Number(a.referenced) || Number(b.sameFilm) - Number(a.sameFilm))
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
