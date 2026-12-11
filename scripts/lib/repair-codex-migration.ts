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
import type { AskedLane } from "../../db/shared/lanes"
import { laneDisplayName } from "../../src/lib/lanes/lane-display"
import { BLANK_LANE_PLACEHOLDER, SOURCE_LANE_PLACEHOLDER } from "../../src/lib/lanes/backfill-plan"
import { isIdmlPair } from "../../src/lib/migrate/idml"
import { migratedFileName } from "../../src/lib/migrate/map"
import {
  legacyCodexFileMeta,
  legacyFileTypeFor,
  migratedFilmUrl,
  type LegacyCodexFileMeta,
} from "../../src/lib/migrate/file-type"
import type { CodexProjectLanguages } from "../../src/lib/migrate/languages"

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

/** A `lanes` row, as much of it as the decision reads. */
export interface LaneRow {
  id: string
  role: string
  language: string | null
  name: string | null
  legacy_tag: string | null
}

export interface LaneChange {
  lane: "source" | "default target"
  /** "fill" a blank lane, or "create" one the project lacks. */
  action: "fill" | "create"
  language: string
}

export interface LaneRepair {
  /** Asks for `ensureProjectLanes(db, projectId, { lanes })`. Empty: nothing to write. */
  asks: AskedLane[]
  changes: LaneChange[]
  /** Why a lane Codex has a language for was left alone. */
  notes: string[]
}

/**
 * A lane names no language: none typed, and no name other than a placeholder.
 * "None typed" is exactly what the lane upsert in db/shared/lanes.ts fills
 * (NULL or '', and on a target lane its own id or an 8-hex id), so a dry run
 * never reports a fill the write would not make.
 */
export function laneIsBlank(lane: LaneRow): boolean {
  const name = (lane.name ?? "").trim()
  const personName = name && name !== BLANK_LANE_PLACEHOLDER && name !== SOURCE_LANE_PLACEHOLDER ? name : null
  if (personName) return false
  const language = lane.language ?? ""
  if (language === "") return true
  return lane.role === "target" && (language === lane.id || /^[0-9a-f]{8}$/.test(language))
}

/**
 * The lane languages to fill, the way `/migrate/ingest` fills them: the source
 * lane and the `''` default target lane (where every migrated translation
 * lands) take Codex's language names while they are blank. A lane is created
 * only where the migration would have made it and the project has none of its
 * kind: a missing source lane, or a `''` lane when there is no target lane at
 * all (the editor then asks "Set target language").
 */
export function decideLaneRepair(
  lanes: readonly LaneRow[],
  laneLanguages: CodexProjectLanguages["laneLanguages"],
): LaneRepair {
  const asks: AskedLane[] = []
  const changes: LaneChange[] = []
  const notes: string[] = []
  const sourceLanguage = laneLanguages?.source?.trim()
  const targetLanguage = laneLanguages?.target?.trim()

  if (sourceLanguage) {
    const source = lanes.find((l) => l.role === "source")
    if (!source) {
      asks.push({ role: "source", language: sourceLanguage })
      changes.push({ lane: "source", action: "create", language: sourceLanguage })
    } else if (laneIsBlank(source)) {
      asks.push({ role: "source", language: sourceLanguage })
      changes.push({ lane: "source", action: "fill", language: sourceLanguage })
    }
  }

  if (targetLanguage) {
    const targets = lanes.filter((l) => l.role === "target")
    const bridge = targets.find((l) => l.legacy_tag === "")
    const others = targets.filter((l) => l !== bridge)
    const sameName = others.find(
      (l) => laneDisplayName({ role: "target", language: l.language, name: l.name }).trim().toLowerCase()
        === targetLanguage.toLowerCase(),
    )
    if (bridge && !laneIsBlank(bridge)) {
      // Named already: nothing to do, and nothing worth a note.
    } else if (sameName) {
      notes.push(`target "${targetLanguage}" left alone: another lane is already called that`)
    } else if (bridge) {
      asks.push({ role: "target", language: targetLanguage, legacyTag: "" })
      changes.push({ lane: "default target", action: "fill", language: targetLanguage })
    } else if (targets.length === 0) {
      asks.push({ role: "target", language: targetLanguage, legacyTag: "" })
      changes.push({ lane: "default target", action: "create", language: targetLanguage })
    } else {
      notes.push(`target "${targetLanguage}" left alone: the project has target lanes but no default lane`)
    }
  }
  return { asks, changes, notes }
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
