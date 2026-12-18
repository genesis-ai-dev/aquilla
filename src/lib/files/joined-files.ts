// Question 280 (Sam, Dec 10, option 2): files joined by a reference are shown
// under a shared group row in the files list, the files level beneath it as
// equals. These pure helpers decide which files are joined, the order the
// list draws them in, and the group row's name.

import { referenceIds } from "@/lib/files/file-references"
import { planFileMove, type PlaceableFile, type SortIndexWrite } from "@/lib/sidebar/file-sort-index"
import { isListedFile, type FileReference } from "@/lib/parsers/types"

type JoinableFile = Pick<FileReference, "id" | "name" | "role" | "anchorFileId" | "references">

export interface JoinedGroup {
  /**
   * The group's identity: its member ids, sorted. Stable however the members
   * are reordered or renamed, so a fold stays with its group.
   */
  key: string
  /** The member ids, in the order the list draws them; the first hosts the group row. */
  fileIds: string[]
}

/**
 * Joined sets among `files`: a file and the files it refers to (either way),
 * by `referenceIds`, the reference cards' own read. An import's anchor is not
 * a reference (Dec 8); a converted episode carries references both ways. A set
 * of one is not a group.
 */
export function joinedFileSets(files: readonly JoinableFile[]): string[][] {
  const ids = new Set(files.map((f) => f.id))
  const parent = new Map<string, string>()
  const find = (id: string): string => {
    let root = id
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!
    return root
  }
  const join = (a: string, b: string) => {
    if (a === b || !ids.has(a) || !ids.has(b)) return
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }
  for (const f of files) parent.set(f.id, f.id)
  const byId = new Map(files.map((f) => [f.id, f]))
  for (const f of files) {
    if (!isListedFile(f)) continue
    for (const ref of referenceIds(f)) {
      const other = byId.get(ref)
      if (other && isListedFile(other)) join(f.id, other.id)
    }
  }
  const sets = new Map<string, string[]>()
  for (const f of files) {
    const root = find(f.id)
    sets.set(root, [...(sets.get(root) ?? []), f.id])
  }
  return [...sets.values()].filter((set) => set.length > 1)
}

/**
 * The list's order with each joined set drawn together, where its first
 * member sits, the members in their own order. Unjoined files keep their
 * places. Returns the same array when nothing is joined.
 */
export function orderWithJoinedGroups<F extends JoinableFile>(
  files: F[],
  sets: readonly string[][],
): { files: F[]; groups: Map<string, JoinedGroup> } {
  const groups = new Map<string, JoinedGroup>()
  if (sets.length === 0) return { files, groups }
  const setOf = new Map<string, readonly string[]>()
  for (const set of sets) for (const id of set) setOf.set(id, set)
  const byId = new Map(files.map((f) => [f.id, f]))
  const out: F[] = []
  const placed = new Set<string>()
  for (const f of files) {
    if (placed.has(f.id)) continue
    const set = setOf.get(f.id)
    const members = set ? files.filter((m) => set.includes(m.id)) : []
    if (members.length < 2) {
      out.push(f)
      placed.add(f.id)
      continue
    }
    const fileIds = members.map((m) => m.id)
    const group: JoinedGroup = { key: [...fileIds].sort().join("|"), fileIds }
    for (const m of members) {
      out.push(byId.get(m.id)!)
      placed.add(m.id)
      groups.set(m.id, group)
    }
  }
  return { files: out, groups }
}

/**
 * The rows a group of the list draws: every file, less the members of a
 * folded joined group after its first (which hosts the group row). The drag
 * list, the insert marker and the moves all count in these rows.
 */
export function drawnFiles<F extends { id: string }>(
  files: readonly F[],
  joined: ReadonlyMap<string, JoinedGroup>,
  isFolded: (group: JoinedGroup) => boolean,
): F[] {
  return files.filter((f) => {
    const group = joined.get(f.id)
    return !group || group.fileIds[0] === f.id || !isFolded(group)
  })
}

/**
 * A slot counted in `drawn` (rows the list draws), as the same slot in
 * `full` (every file of the group, in drawn order): just before the same
 * drawn row, or at the end. Neither list holds the moved file. A file placed
 * before a group's first row lands before the whole group, and one placed
 * after it lands after the group's hidden members too.
 */
export function slotInFullList(
  full: readonly { id: string }[],
  drawn: readonly { id: string }[],
  drawnSlot: number,
): number {
  const before = drawn[drawnSlot]
  if (!before) return full.length
  const at = full.findIndex((f) => f.id === before.id)
  return at === -1 ? full.length : at
}

/**
 * The writes that move `fileId` to `drawnSlot`, counted in `drawn` (the rows
 * the list draws, or `drawnFiles(…, () => true)` for Move up/down, where a
 * joined group is one step), written over `full`, the whole group. The one
 * path for a drag and a nudge, so the marker, the move and the menu agree.
 */
export function planDrawnMove(
  full: readonly PlaceableFile[],
  drawn: readonly PlaceableFile[],
  fileId: string,
  drawnSlot: number,
): SortIndexWrite[] {
  const fullRest = full.filter((f) => f.id !== fileId)
  const drawnRest = drawn.filter((f) => f.id !== fileId)
  return planFileMove(full, fileId, slotInFullList(fullRest, drawnRest, drawnSlot))
}

const EXTENSION = /\.[a-z0-9]{1,5}$/i
const SEPARATORS = /[\s·\-–—_.,:;|/]+$/u

/**
 * The group row's name: the words its members' names start with ("Keeper"
 * for "Keeper.vtt" and "Keeper cues.vtt"), else the first member's name
 * without its extension.
 */
export function joinedGroupName(names: readonly string[]): string {
  const bare = names.map((n) => n.replace(EXTENSION, ""))
  const first = bare[0] ?? ""
  let prefix = first
  for (const n of bare.slice(1)) {
    let i = 0
    while (i < prefix.length && i < n.length && prefix[i]!.toLowerCase() === n[i]!.toLowerCase()) i++
    prefix = prefix.slice(0, i)
  }
  // Whole words only: "Keeper c" from "Keeper cues" / "Keeper cast" is cut
  // back to "Keeper".
  if (bare.some((n) => n.length > prefix.length && /[\p{L}\p{N}]/u.test(n[prefix.length] ?? "") && /[\p{L}\p{N}]$/u.test(prefix))) {
    prefix = prefix.replace(/[\p{L}\p{N}]+$/u, "")
  }
  prefix = prefix.replace(SEPARATORS, "").trim()
  return prefix.length > 0 ? prefix : first
}
