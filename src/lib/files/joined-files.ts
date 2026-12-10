// Question 280 (Sam, Dec 10, option 2): files joined by a reference are shown
// under a shared group row in the files list, the files level beneath it as
// equals. These pure helpers decide which files are joined, the order the
// list draws them in, and the group row's name.

import { newestDubBySubtitles } from "@/lib/dub/dub-link"
import { isListedFile, type FileReference } from "@/lib/parsers/types"

type JoinableFile = Pick<FileReference, "id" | "name" | "role" | "anchorFileId" | "references">

export interface JoinedGroup {
  /** The first member's id, in list order: stable while the members are. */
  key: string
  /** The member ids, in the order the list draws them. */
  fileIds: string[]
}

/**
 * Joined sets among `files`: a file and the files it refers to (either way),
 * and an older Subtitles file and its Dub. A set of one is not a group.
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
  for (const [subtitlesId, dub] of newestDubBySubtitles(files)) join(subtitlesId, dub.id)
  const byId = new Map(files.map((f) => [f.id, f]))
  for (const f of files) {
    if (!isListedFile(f)) continue
    for (const ref of f.references ?? []) {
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
    const group: JoinedGroup = { key: members[0]!.id, fileIds: members.map((m) => m.id) }
    for (const m of members) {
      out.push(byId.get(m.id)!)
      placed.add(m.id)
      groups.set(m.id, group)
    }
  }
  return { files: out, groups }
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
