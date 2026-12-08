// A file's references: the other files of its project it shows beside its own
// lines, read-only, and the files that show it. (COMEANDSEE batch 3, board 18
// References.) One-way (Sam, Dec 8): to show A on B, open B and add A.
//
// Organization-agnostic (Sam, q247–249): nothing here knows what a Dub or a
// Subtitles file is. A file refers to:
//   - its anchor (`anchorFileId`), the link older imports made; and
//   - the files a person added in the References panel (`references`,
//     files.meta, `file.references.set`), in the order they were added.
// Only files the workspace lists take part (an internal timeline companion
// never shows up as a reference), only from the same project, never the file
// itself. An id that names no such file (deleted, or never one of ours) is
// simply not there.

import { isListedFile, type FileReference } from "@/lib/parsers/types"

type RefFile = Pick<FileReference, "id" | "role" | "anchorFileId" | "references">

export interface OutgoingFileReference<F> {
  file: F
  /** Made by an import (the anchor), not by a person: it has no Remove. */
  anchor: boolean
}

export interface FileReferences<F extends RefFile> {
  /** The files this one shows: its anchor first, then the added ones. */
  refersTo: OutgoingFileReference<F>[]
  /** The files that show this one, newest first. */
  referredBy: F[]
}

/** The ids a file refers to: its anchor, then its added references. */
function referenceIds(file: RefFile): string[] {
  const ids: string[] = []
  for (const id of [file.anchorFileId, ...(file.references ?? [])]) {
    if (typeof id === "string" && id && id !== file.id && !ids.includes(id)) ids.push(id)
  }
  return ids
}

export function fileReferences<F extends RefFile>(active: F | null | undefined, files: readonly F[]): FileReferences<F> {
  if (!active || !isListedFile(active)) return { refersTo: [], referredBy: [] }
  const byId = new Map(files.map((f) => [f.id, f]))
  const refersTo: OutgoingFileReference<F>[] = []
  for (const id of referenceIds(active)) {
    const file = byId.get(id)
    if (file && isListedFile(file)) refersTo.push({ file, anchor: id === active.anchorFileId })
  }
  const referredBy = files
    .filter((f) => f.id !== active.id && isListedFile(f) && referenceIds(f).includes(active.id))
    // Ids are UUIDv7: the greatest is the newest.
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  return { refersTo, referredBy }
}

/** The files "Add a reference" offers: every other listed file not already
 *  shown, in the list's order. */
export function addableReferences<F extends RefFile>(active: F | null | undefined, files: readonly F[]): F[] {
  if (!active || !isListedFile(active)) return []
  const taken = new Set(referenceIds(active))
  return files.filter((f) => f.id !== active.id && !taken.has(f.id) && isListedFile(f))
}

/** A file's added references with `id` added at the end (no repeat). */
export function withReference(file: Pick<RefFile, "references">, id: string): string[] {
  const now = file.references ?? []
  return now.includes(id) ? [...now] : [...now, id]
}

/** A file's added references without `id`. */
export function withoutReference(file: Pick<RefFile, "references">, id: string): string[] {
  return (file.references ?? []).filter((x) => x !== id)
}
