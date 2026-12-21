// The pure half of scripts/neon-repair-codex-migration.ts: what to change on
// one already-migrated Codex project, given its rows and the Codex notebooks
// behind them. Kept apart from the GitLab, disk and Postgres plumbing so it can
// be unit-tested.
//
// WHY A REPAIR. The migration now names a file from Codex's `fileDisplayName`,
// puts a subtitle file's playable Codex film on its `file.create`
// (`projectionMeta.coreMediaUrl`), and fills the project's blank lane
// languages from metadata.json. The first two ride on the `file.create`,
// whose id is deterministic, so a re-run is a replay for a project that is
// already here; the lanes fill only beside fresh events. Projects migrated
// before that change keep the notebook stem as the file name, no film and
// blank lanes. This works out the same three things for them, with the SAME
// rules (shared code: map.ts `migratedFileName`, file-type.ts
// `migratedFilmUrl`, languages.ts `codexProjectLanguages`).
//
// A person's work always wins:
//   - a file is renamed only while its name is still the stem and nobody has
//     ever renamed it (no `file.rename` event for it);
//   - a film is set only while the file has none and nobody has ever set or
//     cleared one (no `file.video.set` event for it);
//   - a lane language is filled only while the lane names no language at all
//     (no typed language and no name a person gave it).
import type { CodexNotebookFile } from "../../src/lib/codex-editor/types"
import { isIdmlPair } from "../../src/lib/migrate/idml"
import { migratedFileName } from "../../src/lib/migrate/map"
import {
  legacyCodexFileMeta,
  legacyFileTypeFor,
  migratedFilmUrl,
  type LegacyCodexFileMeta,
} from "../../src/lib/migrate/file-type"
import type { LaneChange } from "../../src/lib/migrate/lane-fill"

// The lane decision is shared with /migrate/ingest (sync-worker), so it lives in src/lib.
export { decideLaneRepair, laneIsBlank, type LaneChange, type LaneRepair, type LaneRow } from "../../src/lib/migrate/lane-fill"

/** A live `files` row of a migrated project. */
export interface MigratedFileRow {
  id: string
  name: string
  kind: string | null
  meta: string | null
}

/** Files a person has renamed / given (or taken away) a film, by file id. */
export interface PersonTouched {
  renamed: ReadonlySet<string>
  filmSet: ReadonlySet<string>
}

export interface CodexPair {
  source?: CodexNotebookFile
  target?: CodexNotebookFile
}

export interface FileRepair {
  rename?: { from: string; to: string }
  film?: string
}

function parseMeta(meta: string | null): Record<string, unknown> {
  if (!meta) return {}
  try {
    const parsed: unknown = JSON.parse(meta)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== ""
}

/** The `legacyCodex` the migration recorded on the row, when it has one. */
function rowLegacyCodex(row: MigratedFileRow): LegacyCodexFileMeta | undefined {
  const legacy = parseMeta(row.meta).legacyCodex
  return legacy && typeof legacy === "object" && !Array.isArray(legacy)
    ? (legacy as LegacyCodexFileMeta)
    : undefined
}

/** Could this row change at all? (Saves reading notebooks for rows that cannot.) */
export function couldRepairFile(row: MigratedFileRow, stem: string, touched: PersonTouched): {
  name: boolean
  film: boolean
} {
  return {
    name: row.name === stem && !touched.renamed.has(row.id),
    film: !hasText(parseMeta(row.meta).coreMediaUrl) && !touched.filmSet.has(row.id),
  }
}

/** Whether the row's film can be decided from the row alone (its recorded `legacyCodex`). */
export function filmKnownFromRow(row: MigratedFileRow): boolean {
  return rowLegacyCodex(row) !== undefined
}

/**
 * What to change on one file, matched to its notebook by id (the caller found
 * `row` by `fileIdFor(projectKey, stem)`). `pair` may be absent when the row
 * alone answers (see `filmKnownFromRow`) and the name is not a candidate.
 */
export function decideFileRepair(
  row: MigratedFileRow,
  stem: string,
  pair: CodexPair | undefined,
  touched: PersonTouched,
): FileRepair {
  const could = couldRepairFile(row, stem, touched)
  const out: FileRepair = {}
  if (could.name && pair && (pair.source || pair.target)) {
    const to = migratedFileName({ relPath: stem, name: stem, ...pair })
    if (to !== row.name) out.rename = { from: row.name, to }
  }
  if (could.film) {
    // The row's own record first: it is what the migration saw. A notebook
    // fills in only for a row that recorded nothing.
    const rowLegacy = rowLegacyCodex(row)
    const legacy = rowLegacy?.videoUrl ? rowLegacy : rowLegacy ?? (pair ? legacyCodexFileMeta(pair) : undefined)
    // The type Aquilla gave the file; for a row still typed `codex` (before
    // the AQU-2211 file-kind backfill), the type the migration would give it.
    const idml = pair ? isIdmlPair(pair) : false
    const fileType = row.kind && row.kind !== "codex"
      ? row.kind
      : idml ? "idml" : legacyFileTypeFor(legacy) ?? "codex"
    const film = migratedFilmUrl(legacy, fileType)
    if (film) out.film = film
  }
  return out
}

/** One line per change, for the dry-run and apply reports. */
export function describeFileRepair(stem: string, repair: FileRepair): string[] {
  const lines: string[] = []
  if (repair.rename) lines.push(`rename  ${JSON.stringify(repair.rename.from)} -> ${JSON.stringify(repair.rename.to)}`)
  if (repair.film) lines.push(`film    ${stem} -> ${repair.film}`)
  return lines
}

export function describeLaneChange(change: LaneChange): string {
  return `lane    ${change.lane} ${change.action === "create" ? "created as" : "filled with"} ${JSON.stringify(change.language)}`
}
