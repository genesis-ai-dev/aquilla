// A file's references: the other files of its project it shows beside its own
// lines, read-only, and the files that show it. (COMEANDSEE batch 3, board 18
// References.) One-way (Sam, Dec 8): to show A on B, open B and add A.
//
// Organization-agnostic (Sam, q247–249; Dec 8: no file is special): a file
// refers to the files a person added in the References panel (`references`,
// files.meta, `file.references.set`), in the order they were added — nothing
// else. An import's link (`anchorFileId`) is not a reference. Only files the
// workspace lists take part, only from the same project, never the file
// itself. An id that names no such file (deleted, or never one of ours) is
// simply not there.

import { isListedFile, type FileReference } from "@/lib/parsers/types"

type RefFile = Pick<FileReference, "id" | "role" | "references">

export interface FileReferences<F extends RefFile> {
  /** The files this one shows, in the order they were added. */
  refersTo: F[]
  /** The files that show this one, newest first. */
  referredBy: F[]
}

/**
 * The ids a file refers to: THE source of truth for "these files are joined".
 * The reference cards, the files list's group rows and its link marks all read
 * it, so a link button never opens onto nothing.
 */
export function referenceIds(file: Pick<RefFile, "id" | "references">): string[] {
  const ids: string[] = []
  for (const id of file.references ?? []) {
    if (typeof id === "string" && id && id !== file.id && !ids.includes(id)) ids.push(id)
  }
  return ids
}

export function fileReferences<F extends RefFile>(active: F | null | undefined, files: readonly F[]): FileReferences<F> {
  if (!active || !isListedFile(active)) return { refersTo: [], referredBy: [] }
  const byId = new Map(files.map((f) => [f.id, f]))
  const refersTo: F[] = []
  for (const id of referenceIds(active)) {
    const file = byId.get(id)
    if (file && isListedFile(file)) refersTo.push(file)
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

/**
 * Sam, Dec 11: "Add a reference" runs the link step ("Link with a reference
 * file…": timings checked and corrected, then paired) when the file added
 * becomes the one lined up with — the first reference, for someone who may
 * pair lines, on a file without an "Import Source cues" sibling (that file
 * keeps its sibling's pairings). Otherwise it only adds.
 */
export function shouldLinkOnAdd({ referenceCount, mayLink, hasCueSibling }: {
  referenceCount: number
  mayLink: boolean
  hasCueSibling: boolean
}): boolean {
  return referenceCount === 0 && mayLink && !hasCueSibling
}
