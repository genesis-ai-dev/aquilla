// COMEANDSEE slice 2, row 77.D — everything `scripts/neon-dub-conversion.ts`
// does except the I/O: which projects hold dubbing files, what each episode's
// two files are called now and will be called, what each holds (so the report
// can say it is kept), and the rename write itself. Kept out of the runner so
// it can be tested against PGlite.
//
// WHAT CONVERTS. An episode used to be one visible subtitle file plus a hidden
// "audio cue file" (files.role = 'audio-cues', anchor_file_id = the subtitle
// file), named "<episode> · audio cues". Slice 1 lists that cue file as the
// episode's Dub. The conversion RENAMES: the subtitle file "X" becomes
// "X · Subtitles" and the cue file becomes "X · Dub". No line, take, approval,
// pairing or film moves; the Dub's Delivers stays unset, which already means
// Audio.
//
// CHARACTERS (COMEANDSEE batch 2, M3; Q106, boards 77 D, 80 A, 82 B/E). A
// converted Dub's heard lines take the character and camera of the subtitle
// lines they are paired with, by the app's own rule (`planInheritedCharacters`
// in src/lib/dub/dub-characters.ts, what an episode import and a sheet import
// already do): only EMPTY fields are filled, a line's own name or camera
// always stands, and a name is taken only when its subtitles name exactly one
// character. Written as ordinary `cast.assign` events, so a re-run finds
// nothing left to fill.
//
// WHICH CUE FILE. Per Subtitles file, the newest live cue file (the greatest
// id: UUIDv7, so the newest), the app's own rule (`newestDubBySubtitles` in
// src/lib/dub/dub-link.ts). An older one a newer one replaced is left as it is
// and reported.
//
// REFERENCES (review Dec 8). An import's link is no longer a reference, so an
// older Dub would lose its row, its pairings and Pull. Fixed in the data: each
// converted episode's Dub gets its Subtitles file as a reference and the
// Subtitles file gets its Dub, both ways, as ordinary `file.references.set`
// events (the References panel's own write), each list keeping what the file
// already had. A file that already refers to the other is left alone, so a
// re-run finds nothing to do.
//
// THE WRITE. Ordinary `file.rename` events, the app's own rename, so History
// and every open copy see a rename: the canonical events row with a
// server_seq, and the projection's own update of `files.name`, in one batch
// per chunk — the same maintenance path `writeLineNames` uses
// (scripts/cast-by-character-fold.ts). Event ids are derived from the file and
// the new name, so a re-run replays as a no-op; a re-plan finds nothing left.

import { createHash } from "node:crypto"
import type { AquillaDb, AquillaStatement } from "../db/shim/postgres"
import { allocateSeqRange, buildBulkEventInsertStmts, buildSettleSeqRangeStmt } from "../sync-worker/src/events/event-insert"
import { buildEventProjectionStmts } from "../sync-worker/src/events/event-projection"
import { planInheritedCharacters, type InheritedCharacter } from "../src/lib/dub/dub-characters"
import type { CameraState } from "../src/lib/sync/cells-read-types"

export { decidePruneGate as decideConversionGate, PRODUCTION_FLAG } from "./phantom-voice-prune"

export const AUDIO_CUES_ROLE = "audio-cues"
export const SUBTITLES_SUFFIX = " · Subtitles"
export const DUB_SUFFIX = " · Dub"

/** "X · Subtitles" → "X"; anything else unchanged. */
export function episodeBaseName(subtitlesName: string): string {
  const name = subtitlesName.trim()
  return name.endsWith(SUBTITLES_SUFFIX) ? name.slice(0, -SUBTITLES_SUFFIX.length).trimEnd() : name
}

export function subtitlesTargetName(subtitlesName: string): string {
  return `${episodeBaseName(subtitlesName)}${SUBTITLES_SUFFIX}`
}

export function dubTargetName(subtitlesName: string): string {
  return `${episodeBaseName(subtitlesName)}${DUB_SUFFIX}`
}

// ---------------------------------------------------------------------------
// Reading

/** Projects that hold at least one live cue file. */
export const CANDIDATE_SQL = `SELECT f.project_id, max(p.name) AS project_name, count(*)::integer AS cue_files
    FROM files f
    LEFT JOIN projects p ON p.id = f.project_id
   WHERE f.role = '${AUDIO_CUES_ROLE}' AND f.deleted_at IS NULL`

export interface ConversionCandidateRow {
  project_id: string
  project_name: string | null
  cue_files: number
}

export async function listConversionCandidates(
  db: AquillaDb,
  opts: { onlyProject?: string; limit?: number } = {},
): Promise<ConversionCandidateRow[]> {
  let sql = CANDIDATE_SQL
  const binds: unknown[] = []
  if (opts.onlyProject) {
    sql += ` AND f.project_id = ?`
    binds.push(opts.onlyProject)
  }
  sql += ` GROUP BY f.project_id ORDER BY f.project_id`
  if (opts.limit !== undefined) sql += ` LIMIT ${Math.floor(opts.limit)}`
  const { results } = await db.prepare(sql).bind(...binds).all<ConversionCandidateRow>()
  return results.map((r) => ({ ...r, cue_files: Number(r.cue_files) }))
}

/**
 * Every file of the project, live or deleted: the plan needs the deleted ones
 * to say why a cue file cannot convert, and the live ones to catch a name
 * already taken. The counters are the app's own (`fileCountersSql`), so the
 * report counts lines exactly as the file list does — and still counts a file
 * whose source lines live only in its revision manifest.
 */
export const PROJECT_FILES_SQL = `SELECT id, name, role, anchor_file_id, deleted_at,
         cell_count, filled_count, approved_count,
         (COALESCE(NULLIF(meta, ''), '{}')::jsonb -> 'references')::text AS references
    FROM files
   WHERE project_id = ?
   ORDER BY id`

export interface ProjectFileRow {
  id: string
  name: string
  role: string | null
  anchor_file_id: string | null
  deleted_at: number | string | null
  cell_count: number
  filled_count: number
  approved_count: number
  /** The file's added references (`files.meta.references`). */
  references?: string[] | null
}

function asReferences(value: unknown): string[] {
  const list = typeof value === "string" ? (() => { try { return JSON.parse(value) as unknown } catch { return [] } })() : value
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string" && x.length > 0) : []
}

export async function loadProjectFiles(db: AquillaDb, projectId: string): Promise<ProjectFileRow[]> {
  const { results } = await db.prepare(PROJECT_FILES_SQL).bind(projectId).all<ProjectFileRow>()
  return results.map((r) => ({
    ...r,
    references: asReferences(r.references),
    cell_count: Number(r.cell_count ?? 0),
    filled_count: Number(r.filled_count ?? 0),
    approved_count: Number(r.approved_count ?? 0),
  }))
}

/** What a file holds besides its counters, read once per project, grouped per file. */
export interface FileHoldings {
  /** Live recordings (`cell_audio`, not deleted, role 'dub'). */
  takes: number
  /** Of those, takes with at least one approval. */
  approvedTakes: number
  /** Live lines naming a character (`cells.metadata.cast_name` on the source row). */
  castLines: number
}

export interface ProjectHoldings {
  byFile: Map<string, FileHoldings>
  /** "fromFileId→toFileId" → live pairings between them. */
  pairings: Map<string, number>
  /** M3: Dub file id → what its heard lines take from their subtitles. */
  inherited?: Map<string, InheritedCharacter[]>
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(", ")
}

export const TAKES_SQL = (n: number): string => `SELECT file_id, count(*)::integer AS takes,
         count(*) FILTER (WHERE validator_count > 0)::integer AS approved_takes
    FROM cell_audio
   WHERE project_id = ? AND file_id IN (${placeholders(n)}) AND deleted = 0 AND role = 'dub'
   GROUP BY file_id`

export const CAST_SQL = (n: number): string => `SELECT file_id, count(DISTINCT cell_id)::integer AS cast_lines
    FROM cells
   WHERE project_id = ? AND file_id IN (${placeholders(n)}) AND side = 'source'
     AND tombstoned_at IS NULL AND metadata ->> 'cast_name' IS NOT NULL
   GROUP BY file_id`

export const PAIRINGS_SQL = (n: number): string => `SELECT from_file_id, to_file_id, count(*)::integer AS pairings
    FROM cell_links
   WHERE project_id = ? AND linked = 1
     AND from_file_id IN (${placeholders(n)}) AND to_file_id IN (${placeholders(n)})
   GROUP BY from_file_id, to_file_id`

export function pairKey(fromFileId: string, toFileId: string): string {
  return `${fromFileId}→${toFileId}`
}

/** Three grouped reads, bounded to the project and to the episode files. */
export async function loadProjectHoldings(
  db: AquillaDb,
  projectId: string,
  fileIds: readonly string[],
): Promise<ProjectHoldings> {
  const byFile = new Map<string, FileHoldings>()
  const pairings = new Map<string, number>()
  if (fileIds.length === 0) return { byFile, pairings }
  const ids = [...new Set(fileIds)]
  const entry = (id: string): FileHoldings => {
    let held = byFile.get(id)
    if (!held) byFile.set(id, (held = { takes: 0, approvedTakes: 0, castLines: 0 }))
    return held
  }
  const takes = await db.prepare(TAKES_SQL(ids.length)).bind(projectId, ...ids)
    .all<{ file_id: string; takes: number; approved_takes: number }>()
  for (const r of takes.results) {
    entry(r.file_id).takes = Number(r.takes)
    entry(r.file_id).approvedTakes = Number(r.approved_takes)
  }
  const cast = await db.prepare(CAST_SQL(ids.length)).bind(projectId, ...ids)
    .all<{ file_id: string; cast_lines: number }>()
  for (const r of cast.results) entry(r.file_id).castLines = Number(r.cast_lines)
  const links = await db.prepare(PAIRINGS_SQL(ids.length)).bind(projectId, ...ids, ...ids)
    .all<{ from_file_id: string; to_file_id: string; pairings: number }>()
  for (const r of links.results) pairings.set(pairKey(r.from_file_id, r.to_file_id), Number(r.pairings))
  return { byFile, pairings }
}

// ---------------------------------------------------------------------------
// Planning (pure)

export interface FileRename {
  fileId: string
  from: string
  to: string
}

export interface EpisodeFileSide {
  fileId: string
  name: string
  /** The name it gets; null when it already has it. */
  becomes: string | null
}

export interface ConvertEpisode {
  status: "convert" | "already-converted"
  subtitles: EpisodeFileSide & { lines: number; translated: number; approved: number; takes: number; castLines: number }
  dub: EpisodeFileSide & { heardLines: number; takes: number; approvedTakes: number; castLines: number }
  /** Live pairings between the two files, either direction. */
  pairings: number
  /** M3: heard lines that take a character or camera from their subtitles. */
  inherits: number
  /** References still to add: the Dub → its Subtitles file, the Subtitles → its Dub. */
  referencesToAdd: number
}

/** One file's reference list as it will stand. */
export interface ReferenceWrite {
  fileId: string
  /** The list the plan saw. */
  from: string[]
  to: string[]
}

export type RefusalReason = "anchor-missing" | "anchor-deleted" | "replaced" | "name-taken"

export interface RefusedCueFile {
  fileId: string
  name: string
  reason: RefusalReason
  /** The plain sentence the report prints. */
  detail: string
}

export interface ProjectConversionPlan {
  projectId: string
  projectName: string | null
  episodes: ConvertEpisode[]
  refused: RefusedCueFile[]
  /** Every rename to write, Subtitles before Dub per episode. */
  renames: FileRename[]
  /** M3: the characters to write, per Dub file. */
  characters: { fileId: string; changes: InheritedCharacter[] }[]
  /** The reference lists to write (each file sees the other). */
  references: ReferenceWrite[]
}

const NO_HOLDINGS: FileHoldings = { takes: 0, approvedTakes: 0, castLines: 0 }

function isLive(f: Pick<ProjectFileRow, "deleted_at">): boolean {
  return f.deleted_at === null || f.deleted_at === undefined
}

/** The live cue files, grouped by the file they anchor to, newest first. */
function cueFilesByAnchor(files: readonly ProjectFileRow[]): Map<string, ProjectFileRow[]> {
  const out = new Map<string, ProjectFileRow[]>()
  for (const f of files) {
    if (f.role !== AUDIO_CUES_ROLE || !isLive(f)) continue
    const key = f.anchor_file_id ?? ""
    const list = out.get(key) ?? []
    list.push(f)
    out.set(key, list)
  }
  for (const list of out.values()) list.sort((a, b) => (a.id > b.id ? -1 : a.id < b.id ? 1 : 0))
  return out
}

/** The ids a project's plan needs holdings for: each live cue file and its anchor. */
/** Each episode's two files: the newest live cue file and the file it anchors to. */
export function episodePairs(files: readonly ProjectFileRow[]): { subtitlesId: string; dubId: string }[] {
  const out: { subtitlesId: string; dubId: string }[] = []
  for (const [anchorId, cues] of cueFilesByAnchor(files)) if (anchorId) out.push({ subtitlesId: anchorId, dubId: cues[0].id })
  return out
}

/** Both files' live lines, with their character and camera. */
export const CHARACTER_CELLS_SQL = `SELECT file_id, cell_id, start_ms, camera_state, metadata ->> 'cast_name' AS cast_name
    FROM cells
   WHERE project_id = ? AND file_id IN (?, ?) AND side = 'source' AND tombstoned_at IS NULL`

/** The live pairings, subtitle line → heard line. */
export const EPISODE_LINKS_SQL = `SELECT from_cell_id, to_cell_id
    FROM cell_links
   WHERE project_id = ? AND kind = 'text-audio' AND linked = 1 AND from_file_id = ? AND to_file_id = ?`

type CharacterRow = { file_id: string; cell_id: string; start_ms: number | string | null; camera_state: string | null; cast_name: string | null }

/** M3: per episode, what the Dub's heard lines take from their subtitles. */
export async function loadInheritedCharacters(
  db: AquillaDb,
  projectId: string,
  pairs: readonly { subtitlesId: string; dubId: string }[],
): Promise<Map<string, InheritedCharacter[]>> {
  const out = new Map<string, InheritedCharacter[]>()
  for (const { subtitlesId, dubId } of pairs) {
    const cells = await db.prepare(CHARACTER_CELLS_SQL).bind(projectId, subtitlesId, dubId).all<CharacterRow>()
    const links = await db.prepare(EPISODE_LINKS_SQL).bind(projectId, subtitlesId, dubId)
      .all<{ from_cell_id: string; to_cell_id: string }>()
    const asCell = (r: CharacterRow) => ({
      id: r.cell_id,
      startTime: r.start_ms == null ? undefined : Number(r.start_ms) / 1000,
      metadata: r.cast_name ? { cast_name: r.cast_name } : undefined,
      cameraState: (r.camera_state ?? undefined) as CameraState | undefined,
    })
    const subtitles = new Map(cells.results.filter((r) => r.file_id === subtitlesId).map((r) => [r.cell_id, asCell(r)]))
    const dubLines = cells.results.filter((r) => r.file_id === dubId).map(asCell)
    const textForCue = new Map<string, string[]>()
    for (const l of links.results) {
      const list = textForCue.get(l.to_cell_id)
      if (list) list.push(l.from_cell_id)
      else textForCue.set(l.to_cell_id, [l.from_cell_id])
    }
    const changes = planInheritedCharacters({ dubLines, textForCue, subtitles })
    if (changes.length > 0) out.set(dubId, changes)
  }
  return out
}

export function episodeFileIds(files: readonly ProjectFileRow[]): string[] {
  const ids: string[] = []
  for (const [anchorId, cues] of cueFilesByAnchor(files)) {
    ids.push(cues[0].id)
    if (anchorId) ids.push(anchorId)
  }
  return ids
}

/**
 * What converting this project would do. Episodes are taken in Subtitles-file
 * id order, and each accepted rename claims its new names, so two episodes can
 * never be given the same name in one run.
 */
export function planProjectConversion(
  project: { projectId: string; projectName: string | null },
  files: readonly ProjectFileRow[],
  holdings: ProjectHoldings = { byFile: new Map(), pairings: new Map() },
): ProjectConversionPlan {
  const byId = new Map(files.map((f) => [f.id, f]))
  // Live names → the files holding them, as they will stand after each accepted episode.
  const taken = new Map<string, Set<string>>()
  const claim = (name: string, id: string) => {
    const key = name.trim()
    const set = taken.get(key) ?? new Set<string>()
    set.add(id)
    taken.set(key, set)
  }
  const release = (name: string, id: string) => taken.get(name.trim())?.delete(id)
  for (const f of files) if (isLive(f)) claim(f.name, f.id)
  const takenByOther = (name: string, own: ReadonlySet<string>): string | undefined => {
    for (const id of taken.get(name.trim()) ?? []) if (!own.has(id)) return id
    return undefined
  }

  const plan: ProjectConversionPlan = {
    projectId: project.projectId,
    projectName: project.projectName,
    episodes: [],
    refused: [],
    renames: [],
    characters: [],
    references: [],
  }

  const groups = [...cueFilesByAnchor(files).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  for (const [anchorId, cues] of groups) {
    const [cue, ...older] = cues
    const anchor = anchorId ? byId.get(anchorId) : undefined
    if (!anchor) {
      for (const f of cues) {
        plan.refused.push({
          fileId: f.id,
          name: f.name,
          reason: "anchor-missing",
          detail: anchorId ? `its Subtitles file (${anchorId}) is missing` : "it names no Subtitles file",
        })
      }
      continue
    }
    if (!isLive(anchor)) {
      for (const f of cues) {
        plan.refused.push({
          fileId: f.id,
          name: f.name,
          reason: "anchor-deleted",
          detail: `its Subtitles file "${anchor.name}" is deleted`,
        })
      }
      continue
    }
    for (const f of older) {
      plan.refused.push({
        fileId: f.id,
        name: f.name,
        reason: "replaced",
        detail: `an older cue file, replaced by "${cue.name}" (${cue.id}); left as it is`,
      })
    }

    const subtitlesTo = subtitlesTargetName(anchor.name)
    const dubTo = dubTargetName(anchor.name)
    const own = new Set([anchor.id, cue.id])
    const clashSub = anchor.name.trim() === subtitlesTo ? undefined : takenByOther(subtitlesTo, own)
    const clashDub = cue.name.trim() === dubTo ? undefined : takenByOther(dubTo, own)
    if (clashSub || clashDub) {
      const clashes = [
        clashSub ? `"${subtitlesTo}" is already taken by ${byId.get(clashSub)?.name === subtitlesTo ? "another file" : "a file this run renames"} (${clashSub})` : null,
        clashDub ? `"${dubTo}" is already taken by ${byId.get(clashDub)?.name === dubTo ? "another file" : "a file this run renames"} (${clashDub})` : null,
      ].filter(Boolean)
      plan.refused.push({ fileId: cue.id, name: cue.name, reason: "name-taken", detail: clashes.join("; ") })
      continue
    }

    const subHeld = holdings.byFile.get(anchor.id) ?? NO_HOLDINGS
    const dubHeld = holdings.byFile.get(cue.id) ?? NO_HOLDINGS
    const subBecomes = anchor.name.trim() === subtitlesTo ? null : subtitlesTo
    const dubBecomes = cue.name.trim() === dubTo ? null : dubTo
    const referenceWrites: ReferenceWrite[] = []
    for (const [f, other] of [[cue, anchor.id], [anchor, cue.id]] as const) {
      const now = f.references ?? []
      if (!now.includes(other)) referenceWrites.push({ fileId: f.id, from: [...now], to: [...now, other] })
    }
    plan.episodes.push({
      status: subBecomes || dubBecomes || referenceWrites.length > 0 ? "convert" : "already-converted",
      subtitles: {
        fileId: anchor.id,
        name: anchor.name,
        becomes: subBecomes,
        lines: anchor.cell_count,
        translated: anchor.filled_count,
        approved: anchor.approved_count,
        takes: subHeld.takes,
        castLines: subHeld.castLines,
      },
      dub: {
        fileId: cue.id,
        name: cue.name,
        becomes: dubBecomes,
        heardLines: cue.cell_count,
        takes: dubHeld.takes,
        approvedTakes: dubHeld.approvedTakes,
        castLines: dubHeld.castLines,
      },
      pairings:
        (holdings.pairings.get(pairKey(anchor.id, cue.id)) ?? 0) + (holdings.pairings.get(pairKey(cue.id, anchor.id)) ?? 0),
      inherits: holdings.inherited?.get(cue.id)?.length ?? 0,
      referencesToAdd: referenceWrites.length,
    })
    plan.references.push(...referenceWrites)
    const inherited = holdings.inherited?.get(cue.id)
    if (inherited?.length) plan.characters.push({ fileId: cue.id, changes: inherited })
    if (subBecomes) {
      plan.renames.push({ fileId: anchor.id, from: anchor.name, to: subBecomes })
      release(anchor.name, anchor.id)
      claim(subBecomes, anchor.id)
    }
    if (dubBecomes) {
      plan.renames.push({ fileId: cue.id, from: cue.name, to: dubBecomes })
      release(cue.name, cue.id)
      claim(dubBecomes, cue.id)
    }
  }
  return plan
}

// ---------------------------------------------------------------------------
// The report (the board's dry-run table, as text)

function n(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

export function formatProjectPlan(plan: ProjectConversionPlan, opts: { applied?: boolean } = {}): string {
  const out: string[] = []
  out.push(`${plan.projectName ?? "(unnamed)"} (${plan.projectId})`)
  for (const ep of plan.episodes) {
    const { subtitles: s, dub: d } = ep
    const arrow = (to: string | null) => (to ? `→ "${to}"` : "→ already named so, unchanged")
    out.push(`  Episode "${episodeBaseName(s.name)}"${ep.status === "already-converted" ? " — already converted, skipped" : ""}`)
    out.push(
      `    Subtitles file  "${s.name}" (${n(s.lines, "subtitle line")}, ${s.translated} translated, ${s.approved} approved, ` +
        `${n(s.takes, "take")}, ${n(s.castLines, "line")} cast) ${arrow(s.becomes)}; all kept`,
    )
    out.push(
      `    Dub file        "${d.name}" (${n(d.heardLines, "heard line")}, ${n(d.takes, "take")}, ${d.approvedTakes} approved, ` +
        `${n(d.castLines, "line")} cast) ${arrow(d.becomes)}; all kept`,
    )
    out.push(`    Pairings        ${ep.pairings} → the link, Subtitles → Dub, one way (nothing written)`)
    out.push(`    Character sheets → each file keeps its own`)
    out.push(
      ep.inherits > 0
        ? `    Characters      → ${n(ep.inherits, "heard line")} take the character/camera of their paired subtitles (empty fields only)`
        : `    Characters      → nothing to take from the subtitles`,
    )
    out.push(
      ep.referencesToAdd > 0
        ? `    References      → ${n(ep.referencesToAdd, "reference")} added, so each file shows the other`
        : `    References      → each file already shows the other`,
    )
  }
  for (const r of plan.refused) out.push(`  CANNOT CONVERT "${r.name}" (${r.fileId}): ${r.detail}`)
  if (plan.episodes.length === 0 && plan.refused.length === 0) out.push(`  no dubbing files`)
  const characterWrites = plan.characters.reduce((sum, c) => sum + c.changes.length, 0)
  if (!opts.applied && (plan.renames.length > 0 || characterWrites > 0 || plan.references.length > 0)) {
    out.push(
      `  Nothing changes until the deploy runs it for real (${n(plan.renames.length, "rename")}, ` +
        `${n(characterWrites, "character write")}, ${n(plan.references.length, "reference list")} planned).`,
    )
  }
  return out.join("\n")
}

// ---------------------------------------------------------------------------
// The write

/**
 * The rename event's id: derived from its server_seq, so every write is a NEW
 * event. (A re-run after someone renamed a file back must log a second rename
 * in History; an id from the name alone would collide, drop the event row,
 * and still move the name.) Re-runs of an already-converted episode never get
 * here: the plan skips them.
 */
export function renameEventId(projectId: string, fileId: string, name: string, serverSeq: number): string {
  const hex = createHash("sha256").update(`dub-conversion:${projectId}:${fileId}:${name}:${serverSeq}`).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** Events per write batch: well inside the worker's statement budget. */
export const RENAME_CHUNK = 500

/** The `file.rename` event for one rename, exactly as the app's rename sends it. */
export function renameEvent(projectId: string, rename: FileRename, author: string, now: number, serverSeq: number) {
  return {
    id: renameEventId(projectId, rename.fileId, rename.to, serverSeq),
    schemaVersion: 1,
    projectId,
    fileId: rename.fileId,
    cellId: null,
    parentId: null,
    kind: "file.rename" as const,
    author,
    payload: { name: rename.to },
    clientTs: now,
    serverTs: now,
    serverSeq,
  }
}

/**
 * Write each rename as a `file.rename` event: the canonical events row (with a
 * server_seq, so every open copy of the project picks it up on its next sync)
 * and the projection's own update of `files.name`, in one batch per chunk.
 */
export async function writeRenames(
  db: AquillaDb,
  projectId: string,
  renames: readonly FileRename[],
  author: string,
): Promise<number> {
  let written = 0
  // Only a file still named what the plan saw is renamed: a stale plan (a
  // replay, or a file renamed since the dry run) writes nothing for it.
  const currentNames = new Map((await loadProjectFiles(db, projectId)).map((f) => [f.id, f.name]))
  const live = renames.filter((r) => currentNames.get(r.fileId) === r.from)
  for (let i = 0; i < live.length; i += RENAME_CHUNK) {
    const chunk = live.slice(i, i + RENAME_CHUNK)
    const firstSeq = await allocateSeqRange(db, projectId, chunk.length)
    const now = Date.now()
    const events = chunk.map((r, j) => renameEvent(projectId, r, author, now, firstSeq + j))
    const stmts: AquillaStatement[] = buildBulkEventInsertStmts(
      db,
      events.map(({ payload, ...e }) => ({ ...e, payloadJson: JSON.stringify(payload) })),
    )
    for (const event of events) buildEventProjectionStmts(db, event, stmts)
    stmts.push(buildSettleSeqRangeStmt(db, projectId, firstSeq))
    await db.batch(stmts)
    written += chunk.length
  }
  return written
}

// ---------------------------------------------------------------------------
// M3: the characters

export function castAssignEventId(projectId: string, fileId: string, cellId: string, serverSeq: number): string {
  const hex = createHash("sha256").update(`dub-conversion-cast:${projectId}:${fileId}:${cellId}:${serverSeq}`).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** The `cast.assign` event for one heard line, as the app's own fill sends it. */
export function castAssignEvent(
  projectId: string, fileId: string, change: InheritedCharacter, author: string, now: number, serverSeq: number,
) {
  return {
    id: castAssignEventId(projectId, fileId, change.cellId, serverSeq),
    schemaVersion: 1,
    projectId,
    fileId,
    cellId: change.cellId,
    parentId: null,
    kind: "cast.assign" as const,
    author,
    payload: { castName: change.castName, ...(change.cameraState ? { cameraState: change.cameraState } : {}) },
    clientTs: now,
    serverTs: now,
    serverSeq,
  }
}

/**
 * Write each Dub's inherited characters as `cast.assign` events, the same
 * path as the renames. Re-planned against the database first, so a line
 * someone named since the dry run keeps its name.
 */
export async function writeInheritedCharacters(
  db: AquillaDb,
  projectId: string,
  pairs: readonly { subtitlesId: string; dubId: string }[],
  author: string,
): Promise<number> {
  const fresh = await loadInheritedCharacters(db, projectId, pairs)
  const all = [...fresh].flatMap(([fileId, changes]) => changes.map((change) => ({ fileId, change })))
  let written = 0
  for (let i = 0; i < all.length; i += RENAME_CHUNK) {
    const chunk = all.slice(i, i + RENAME_CHUNK)
    const firstSeq = await allocateSeqRange(db, projectId, chunk.length)
    const now = Date.now()
    const events = chunk.map(({ fileId, change }, j) => castAssignEvent(projectId, fileId, change, author, now, firstSeq + j))
    const stmts: AquillaStatement[] = buildBulkEventInsertStmts(
      db,
      events.map(({ payload, ...e }) => ({ ...e, payloadJson: JSON.stringify(payload) })),
    )
    for (const event of events) buildEventProjectionStmts(db, event, stmts)
    stmts.push(buildSettleSeqRangeStmt(db, projectId, firstSeq))
    await db.batch(stmts)
    written += chunk.length
  }
  return written
}

// ---------------------------------------------------------------------------
// References (review Dec 8)

export function referencesEventId(projectId: string, fileId: string, serverSeq: number): string {
  const hex = createHash("sha256").update(`dub-conversion-references:${projectId}:${fileId}:${serverSeq}`).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/** The `file.references.set` event for one file, as the References panel sends it. */
export function referencesEvent(projectId: string, write: ReferenceWrite, author: string, now: number, serverSeq: number) {
  return {
    id: referencesEventId(projectId, write.fileId, serverSeq),
    schemaVersion: 1,
    projectId,
    fileId: write.fileId,
    cellId: null,
    parentId: null,
    kind: "file.references.set" as const,
    author,
    payload: { references: write.to },
    clientTs: now,
    serverTs: now,
    serverSeq,
  }
}

/**
 * Write each reference list as a `file.references.set` event, the same path
 * as the renames. Re-checked against the database first: a file whose list
 * changed since the dry run is re-planned from what it holds now (its own
 * references kept, the other file added), and one that already refers to the
 * other file is skipped.
 */
export async function writeReferences(
  db: AquillaDb,
  projectId: string,
  writes: readonly ReferenceWrite[],
  author: string,
): Promise<number> {
  const current = new Map((await loadProjectFiles(db, projectId)).map((f) => [f.id, f.references ?? []]))
  const live: ReferenceWrite[] = []
  for (const w of writes) {
    const now = current.get(w.fileId)
    if (!now) continue
    const added = w.to.filter((id) => !w.from.includes(id))
    if (added.every((id) => now.includes(id))) continue
    live.push({ fileId: w.fileId, from: now, to: [...now, ...added.filter((id) => !now.includes(id))] })
  }
  for (let i = 0; i < live.length; i += RENAME_CHUNK) {
    const chunk = live.slice(i, i + RENAME_CHUNK)
    const firstSeq = await allocateSeqRange(db, projectId, chunk.length)
    const now = Date.now()
    const events = chunk.map((w, j) => referencesEvent(projectId, w, author, now, firstSeq + j))
    const stmts: AquillaStatement[] = buildBulkEventInsertStmts(
      db,
      events.map(({ payload, ...e }) => ({ ...e, payloadJson: JSON.stringify(payload) })),
    )
    for (const event of events) buildEventProjectionStmts(db, event, stmts)
    stmts.push(buildSettleSeqRangeStmt(db, projectId, firstSeq))
    await db.batch(stmts)
  }
  return live.length
}
