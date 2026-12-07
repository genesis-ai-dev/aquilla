import { compareByCanonicalBookOrder, bookCodeFromFileName, bookCodeFromFileNameStrict } from "@/lib/file-labeling/bible-book-names"
import { getTestament } from "@/lib/codex-editor/bible-books"
import type { MessageKey } from "@/lib/i18n/messages/en"

export interface CorpusGroup<T = unknown> {
  /**
   * Stable identity string — the raw corpus marker for a named group, or the
   * literal `"Ungrouped"` sentinel for the synthetic no-marker bucket.
   * Callers compare/key on THIS field (`group.label === "Ungrouped"`,
   * `collapsed.has(group.label)`, …) — it must never be swapped for a
   * translated string, or every one of those comparisons silently breaks in
   * a non-English locale. Named-group values are user/import-authored data
   * (a season name, "OT"/"NT", …) and are correctly never translated either.
   */
  label: string
  /**
   * Set ONLY on the synthetic "Ungrouped" bucket — the catalog key for its
   * user-visible text. `src/lib/` can't call `useT()`, so the caller
   * resolves it with `t()` at render time, falling back to the raw `label`
   * for named groups (`group.labelKey ? t(group.labelKey) : group.label`).
   */
  labelKey?: MessageKey
  /**
   * Set ONLY when at least one member landed here through the AQU-1084
   * fallback (no `corpusMarker`; testament derived from `bookCode` or, for
   * migrated files, from the file name) rather than through its own marker. `renameCorpus` matches on `corpusMarker`, so
   * renaming such a group would skip those members — callers hide the rename
   * affordance when this is set.
   */
  derived?: true
  files: T[]
}

/** The subset of a file the grouping reads. `type` is a plain string rather
 *  than `FileType` because migrated Codex projects arrive with `"codex"`,
 *  which the union does not name (see `src/lib/migrate/map.ts`). */
export interface GroupableFile {
  name: string
  corpusMarker?: string
  bookCode?: string
  type?: string
  hasScriptureContent?: boolean
  /**
   * AQU-1569: hand-placed position within the file's own group, from
   * `files.meta.sortIndex` (the `file.reorder` event). Fractional on purpose —
   * placing a file between two neighbours is the midpoint of their indices, so
   * two leads moving different files at once do not have to agree on integers.
   *
   * Absent on every file until someone reorders that group, which is what
   * keeps existing projects byte-for-byte identical: the comparator falls
   * straight through to the name-derived rules below.
   */
  sortIndex?: number
  /** COMEANDSEE batch 2 (D11): a Dub (role "audio-cues") follows the file
   *  it is anchored to. */
  id?: string
  role?: string
  anchorFileId?: string | null
}

// File types whose members may be Scripture books even when the record
// carries no `bookCode`: the native Scripture formats, plus `"codex"`, the
// kind the legacy-project migrator stamps on every non-IDML file. A file of
// any other type that happens to be named "ACT" is not a Bible book.
const NAME_FALLBACK_TYPES: ReadonlySet<string> = new Set(["usfm", "ebible", "helloao", "codex"])

function mayBeScripture(file: GroupableFile): boolean {
  return file.hasScriptureContent === true || (file.type !== undefined && NAME_FALLBACK_TYPES.has(file.type))
}

/**
 * Identity string of the synthetic no-marker bucket — the value callers
 * compare `CorpusGroup.label` against. i18n-exempt control-flow value, not
 * display text (see the `label` doc comment); `labelKey` carries what the
 * user reads.
 */
export const UNGROUPED_GROUP = "Ungrouped"

function normalize(marker: string): string {
  return marker.trim().toLowerCase()
}

/**
 * A `sortIndex` is only usable if it is a real finite number: the value
 * arrives as raw JSON off the wire (`files.meta`), where a newer client, a
 * hand-edited blob or a failed parse could leave a string, a NaN or an
 * Infinity. An unusable index is treated as absent rather than allowed to
 * poison the sort with a non-transitive comparison.
 */
export function usableSortIndex(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * AQU-1569: the hand-placed order, when there is one.
 *
 * Returns `null` for "these two say nothing about each other" so the caller
 * falls through to the automatic rules. Three cases:
 *
 * - both placed, different indices → the indices decide;
 * - both placed, SAME index → `null`, and today's comparator breaks the tie
 *   (two devices can mint the same midpoint; the order must still be stable);
 * - one placed → the placed one comes first, so a group that gains an
 *   unordered file keeps its hand-placed run intact at the top instead of
 *   scrambling around the newcomer.
 */
function sortIndexCompare(a: GroupableFile, b: GroupableFile): number | null {
  const ai = usableSortIndex(a.sortIndex)
  const bi = usableSortIndex(b.sortIndex)
  if (ai !== undefined && bi !== undefined) return ai === bi ? null : ai - bi
  if (ai !== undefined) return -1
  if (bi !== undefined) return 1
  return null
}

// Bible books in OT/NT corpora are sorted canonically (Genesis → Revelation,
// not alphabetically) so the sidebar reads like a Bible (#32). Non-book files
// inside the same corpus fall through the shared comparator to alphabetic. Files
// in a non-OT/NT named corpus (seasons, custom groupings) stay purely
// alphabetic.
//
// A hand-placed order (AQU-1569) wins over all of that — it is the one signal
// that came from a person rather than from a file name.
function corpusFileCompare(label: string, a: GroupableFile, b: GroupableFile): number {
  const placed = sortIndexCompare(a, b)
  if (placed !== null) return placed
  if (label === "OT" || label === "NT") return compareByCanonicalBookOrder(a.name, b.name)
  return a.name.localeCompare(b.name)
}

/**
 * The Bible book a file holds, as a USFM code: its server-backed `bookCode`,
 * or, for a scripture-capable file without one (a migrated Codex project's
 * "1CH"), the code read off its name. Undefined for anything else. Shared by
 * the grouping below and by the translation import's book matching (AQU-1365),
 * so both agree on which file is which book.
 */
export function fileBookCode(file: GroupableFile): string | undefined {
  return file.bookCode || (mayBeScripture(file) ? bookCodeFromFileName(file.name) : undefined)
}

/**
 * True when `fileBookCode` is more than a guess: the file stores its book, or
 * its name names the book outright ("JON-source", "Judges"), not just starts
 * or ends with three letters that happen to be a code. AQU-1365 review: the
 * translation check only offers to update a file's source text in place on
 * this, since a wrong guess would reconcile one book's verses over another's.
 */
export function fileBookCodeIsCertain(file: GroupableFile): boolean {
  if (file.bookCode) return true
  return mayBeScripture(file) && bookCodeFromFileNameStrict(file.name) !== undefined
}

/** The testament a Scripture file's book code puts it in, if it has one. */
function derivedTestament(file: GroupableFile): string | undefined {
  const code = fileBookCode(file)
  return code ? getTestament(code) : undefined
}

/**
 * The marker a file groups under. `corpusMarker` always wins so custom
 * groupings (seasons, series, …) are untouched. It is client-local state
 * though, and often missing after a reload or on a fresh device (see
 * `src/lib/file-labeling/detect.ts`), which used to drop every Bible book
 * into "Ungrouped" exactly when a new user opened the project. When it is
 * absent, the server-backed `bookCode` still tells us the testament (AQU-1084).
 *
 * Projects migrated from legacy Codex carry neither: the migrator never sets
 * `bookCode` (`src/lib/migrate/map.ts`) and the rename banner that would set
 * `corpusMarker` skips their `"codex"` type. Their files are named by bare
 * book code ("1CH"), so as a last resort the code is read off the file name,
 * with the same rule the rename detector uses, for scripture-capable files
 * only (PR #504 review, 2026-09-07).
 */
function resolveMarker(file: GroupableFile): { marker: string; derived: boolean } | null {
  const raw = file.corpusMarker?.trim()
  if (raw) return { marker: raw, derived: false }
  const testament = derivedTestament(file)
  if (testament) return { marker: testament, derived: true }
  return null
}

/**
 * AQU-1702: the group label a file WOULD land under if its `corpusMarker`
 * were `marker` (`null` / blank = cleared). The answer is not always the
 * marker: clearing a Bible book's marker hands it back to the `derived`
 * testament fallback above, so "move this to Ungrouped" is a thing the
 * sidebar cannot always express. A cross-group drag asks this before it
 * writes, and refuses the drop when the answer is not the group the pointer
 * was over — never a silent visual-only move.
 */
export function groupLabelForMarker(file: GroupableFile, marker: string | null): string {
  const trimmed = marker?.trim()
  if (trimmed) return trimmed
  return derivedTestament(file) ?? UNGROUPED_GROUP
}

/** Whether two group labels name the same group, by the same rule `groupByCorpus` keys on. */
export function sameGroup(a: string, b: string): boolean {
  return normalize(a) === normalize(b)
}

/**
 * COMEANDSEE batch 2 (D11, board 77 B: "207 · Subtitles", then "207 · Dub"):
 * a Dub sits right after the Subtitles file it is linked from, wherever the
 * name order put it ("Dub" sorts before "Subtitles"). A Dub someone placed by
 * hand stays where they put it; a Dub whose Subtitles are not in the list
 * keeps its place.
 */
export function dubsAfterTheirSubtitles<T extends GroupableFile>(files: T[]): T[] {
  const ids = new Set(files.map((f) => f.id).filter(Boolean))
  const follows = (f: T) =>
    f.role === "audio-cues" && f.anchorFileId && f.anchorFileId !== f.id && ids.has(f.anchorFileId)
    && usableSortIndex(f.sortIndex) === undefined
  const moving = files.filter(follows)
  if (moving.length === 0) return files
  const out = files.filter((f) => !follows(f))
  for (const dub of moving) {
    const at = out.findIndex((f) => f.id === dub.anchorFileId)
    if (at === -1) out.push(dub)
    else out.splice(at + 1, 0, dub)
  }
  return out
}

export function groupByCorpus<T extends GroupableFile>(
  files: T[],
): CorpusGroup<T>[] {
  const groupsByKey = new Map<string, CorpusGroup<T>>()
  const ungrouped: T[] = []

  for (const file of files) {
    const resolved = resolveMarker(file)
    if (!resolved) {
      ungrouped.push(file)
      continue
    }
    const key = normalize(resolved.marker)
    const existing = groupsByKey.get(key)
    if (existing) {
      existing.files.push(file)
      if (resolved.derived) existing.derived = true
    } else {
      const group: CorpusGroup<T> = { label: resolved.marker, files: [file] }
      if (resolved.derived) group.derived = true
      groupsByKey.set(key, group)
    }
  }

  for (const group of groupsByKey.values()) {
    group.files.sort((a, b) => corpusFileCompare(group.label, a, b))
    group.files = dubsAfterTheirSubtitles(group.files)
  }
  // Marker-less files (e.g. existing Codex projects that never carried a
  // corpusMarker) still read like a Bible: canonical book order first, with
  // non-book files falling back to alphabetic. Previously this bucket was
  // purely alphabetic, which is exactly the sidebar complaint in AQU-582.
  ungrouped.sort((a, b) => {
    const placed = sortIndexCompare(a, b)
    return placed !== null ? placed : compareByCanonicalBookOrder(a.name, b.name)
  })

  const named: CorpusGroup<T>[] = Array.from(groupsByKey.values()).sort((a, b) => {
    if (a.label === "OT" && b.label !== "OT") return -1
    if (b.label === "OT" && a.label !== "OT") return 1
    if (a.label === "NT" && b.label !== "NT") return -1
    if (b.label === "NT" && a.label !== "NT") return 1
    return a.label.localeCompare(b.label)
  })

  if (ungrouped.length > 0) {
    named.push({ label: UNGROUPED_GROUP, labelKey: "nav.fileList.ungroupedLabel", files: dubsAfterTheirSubtitles(ungrouped) })
  }
  return named
}
