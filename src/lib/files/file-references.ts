// A file's references: the other files of its project it shows beside its own
// lines, and the files that show it. (COMEANDSEE batch 3, board 18 References;
// the Oct 22 decision: "a file can show another file of the same project
// beside its own lines, read-only… Live; one-way, or both ways if you opt in.")
//
// Organization-agnostic (Sam, q247–249): nothing here knows what a Dub or a
// Subtitles file is. A reference is the one file-to-file link the data has,
// `anchorFileId`: the file that carries it REFERS TO its anchor, one way. Only
// files the workspace lists take part (an internal timeline companion never
// shows up as a reference).
//
// "Both ways" is the referring file's opt-in to show itself on the file it
// refers to too. It is a view choice and writes nothing to the project, so it
// is kept per person, per browser, like the media view's arrangement
// (media-dock-layout.ts) — keyed on the referring file. Storage that fails
// (private mode) simply leaves it off.

import { useCallback, useSyncExternalStore } from "react"

import type { CellData } from "@/hooks/useCells"
import { isStructuralCell } from "@/lib/cells/structural"
import { isListedFile, type FileReference } from "@/lib/parsers/types"
import { importDisplayLabel } from "@/lib/scripture-reference"

type RefFile = Pick<FileReference, "id" | "role" | "anchorFileId">

export interface FileReferences<F extends RefFile> {
  /** The file this one shows (its anchor), when that file is in the project. */
  refersTo: F | null
  /** The files that show this one, newest first. */
  referredBy: F[]
}

export function fileReferences<F extends RefFile>(active: F | null | undefined, files: readonly F[]): FileReferences<F> {
  if (!active || !isListedFile(active)) return { refersTo: null, referredBy: [] }
  const refersTo = active.anchorFileId
    ? (files.find((f) => f.id === active.anchorFileId && f.id !== active.id && isListedFile(f)) ?? null)
    : null
  const referredBy = files
    .filter((f) => f.id !== active.id && f.anchorFileId === active.id && isListedFile(f))
    // Ids are UUIDv7: the greatest is the newest, which is the one the
    // timeline follows (`audioCueSibling`).
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  return { refersTo, referredBy }
}

/**
 * The cards a file's lines make in a reference lane on ANOTHER file's
 * timeline: every timed line, read-only, numbered as its own table numbers it
 * (an import's own label when it has one, else the count of numbered lines).
 */
export function referenceLaneCells(cells: readonly CellData[]): CellData[] {
  const out: CellData[] = []
  let ordinal = 0
  for (const cell of cells) {
    if (isStructuralCell(cell.type)) continue
    const label = importDisplayLabel(cell.metadata)
    if (label === null) continue
    ordinal += 1
    if (typeof cell.startTime !== "number") continue
    out.push({
      ...cell,
      cellLabel: typeof label === "string" && label ? label : String(ordinal),
      endTime: cell.endTime ?? cell.startTime,
      type: "cue",
    })
  }
  return out.sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0))
}

// ——— Both ways: per person, per browser, keyed on the referring file.

const KEY_PREFIX = "aquilla:referenceBothWays:"
const listeners = new Set<() => void>()

export function readBothWays(referringFileId: string | null | undefined): boolean {
  if (!referringFileId) return false
  try {
    return localStorage.getItem(`${KEY_PREFIX}${referringFileId}`) === "1"
  } catch {
    return false
  }
}

export function writeBothWays(referringFileId: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(`${KEY_PREFIX}${referringFileId}`, "1")
    else localStorage.removeItem(`${KEY_PREFIX}${referringFileId}`)
  } catch {
    /* private mode: it just won't be remembered */
  }
  for (const l of listeners) l()
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(KEY_PREFIX)) l()
  }
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(l)
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage)
  }
}

/** Whether `referringFileId` also shows itself on the file it refers to. */
export function useBothWays(referringFileId: string | null | undefined): [boolean, (on: boolean) => void] {
  // The snapshot is the stored value itself (a boolean), so it is stable.
  const on = useSyncExternalStore(subscribe, () => readBothWays(referringFileId), () => false)
  const set = useCallback(
    (next: boolean) => {
      if (referringFileId) writeBothWays(referringFileId, next)
    },
    [referringFileId],
  )
  return [on, set]
}
