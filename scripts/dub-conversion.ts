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
// VOICES. A voice picked for ONE line is stored in the project's voice
// settings under that line's id, so it does not follow the name. Without this
// a Dub line falls back to its character's voice, or to the narrator. The
// rules are on `planLineVoices`. They are settings, not events, so they are
// written on their own (`writeLineVoices`), before everything else: a run that
// stops after them has not converted the episode yet, and the next run plans
// them again. An episode this script has converted before is only reported,
// unless the run says `--voices`: a later run cannot tell "never carried over"
// from "a person recast this character on the Dub since", so it takes someone
// reading the dry run to say which it is. "Converted before" means the
// log shows the Dub named "… · Dub" at some point (`loadConvertedDubs`), so
// renaming either file later does not turn it back into a new episode.
//
// LINES STORED OUTSIDE `cells`. A file imported since late November keeps its
// source lines in a revision manifest in object storage (files.source_virtual,
// AQU-2459), and `cells` holds only the ones edited since. This script has a
// database connection and no storage, so it cannot see who speaks such a line,
// and it refuses the episode before writing anything. One that already
// looks like a Dub is not refused, but reported as not checked.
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
import { loadProjectSettings } from "../db/shared/projects"
import { applyTtsOps, type TtsOp } from "../db/shared/tts-ops"
import { ttsSettingsGrowthProblem } from "../db/shared/tts-settings-caps"
import { migrateProjectTts, ttsRowStmts, type TtsRowChange } from "../db/shared/tts-settings-rows"
import { laneTtsSettings } from "../src/lib/audio/lane-cast"
import { laneScopedTtsSettings } from "../src/lib/audio/voice-lanes"
import { NO_CAST_VOICE, assignedCastVoiceId, castNameOf, getVoiceLibrary, type CastSubject } from "../src/lib/audio/voices"
import { planInheritedCharacters, type InheritedCharacter } from "../src/lib/dub/dub-characters"
import type { ProjectTtsSettings } from "../src/lib/parsers/types"
import type { CameraState } from "../src/lib/sync/cells-read-types"

export { decidePruneGate as decideConversionGate, PRODUCTION_FLAG } from "./phantom-voice-prune"

export const AUDIO_CUES_ROLE = "audio-cues"
export const SUBTITLES_SUFFIX = " · Subtitles"
export const DUB_SUFFIX = " · Dub"

const isDubName = (name: string | null): boolean => name?.trim().endsWith(DUB_SUFFIX) ?? false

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
         (COALESCE(NULLIF(meta, ''), '{}')::jsonb -> 'references')::text AS references,
         source_virtual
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
  /** Its source lines live in object storage, not in `cells` (AQU-2459). */
  source_virtual?: boolean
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
  /** Dub file id → the voices its heard lines take from their subtitles. */
  voices?: Map<string, LineVoicePlan>
  /** The Dub files that are past their conversion, from the log. */
  converted?: Set<string>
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
  /** The voices picked line by line on the subtitles; null when not read. */
  voices: LineVoicePlan | null
  /** Converted by an earlier run, and this one was not told `--voices`: report only. */
  voicesHeldBack: boolean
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

export type RefusalReason = "anchor-missing" | "anchor-deleted" | "replaced" | "name-taken" | "lines-in-storage"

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
  /** Files that look like Dubs already, whose lines this script cannot read. */
  notChecked: { fileId: string; name: string; detail: string }[]
  /** Every rename to write, Subtitles before Dub per episode. */
  renames: FileRename[]
  /** M3: the characters to write, per Dub file. */
  characters: { fileId: string; changes: InheritedCharacter[] }[]
  /** The reference lists to write (each file sees the other). */
  references: ReferenceWrite[]
  /** The line voices to write, per Dub file. */
  voices: { fileId: string; entries: LineVoiceEntry[] }[]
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

interface EpisodeLine {
  id: string
  startTime?: number
  metadata?: { cast_name: string }
  cameraState?: CameraState
}

/** An episode's lines and which subtitle lines each heard line performs. */
interface EpisodeLines {
  dubLines: EpisodeLine[]
  textForCue: Map<string, string[]>
  subtitles: Map<string, EpisodeLine>
}

async function loadEpisodeLines(
  db: AquillaDb,
  projectId: string,
  { subtitlesId, dubId }: { subtitlesId: string; dubId: string },
): Promise<EpisodeLines> {
  const cells = await db.prepare(CHARACTER_CELLS_SQL).bind(projectId, subtitlesId, dubId).all<CharacterRow>()
  const links = await db.prepare(EPISODE_LINKS_SQL).bind(projectId, subtitlesId, dubId)
    .all<{ from_cell_id: string; to_cell_id: string }>()
  const asCell = (r: CharacterRow): EpisodeLine => ({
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
  return { dubLines, textForCue, subtitles }
}

/** M3: per episode, what the Dub's heard lines take from their subtitles. */
export async function loadInheritedCharacters(
  db: AquillaDb,
  projectId: string,
  pairs: readonly { subtitlesId: string; dubId: string }[],
): Promise<Map<string, InheritedCharacter[]>> {
  const out = new Map<string, InheritedCharacter[]>()
  for (const pair of pairs) {
    const changes = planInheritedCharacters(await loadEpisodeLines(db, projectId, pair))
    if (changes.length > 0) out.set(pair.dubId, changes)
  }
  return out
}

// ---------------------------------------------------------------------------
// Voices picked for one line

/** One cast entry to add for a Dub line. */
export interface LineVoiceEntry {
  cellId: string
  /** The language whose own cast it goes in; null for the project-wide cast. */
  lane: string | null
  /** A voice id, or `NO_CAST_VOICE` for a deliberate "no voice". */
  voiceId: string
}

export interface LineVoicePlan {
  entries: LineVoiceEntry[]
  /** Heard lines the cast gives a voice (in any language) now, and after the run. */
  voicedBefore: number
  voicedAfter: number
  /** Lines whose subtitles speak in different voices, in at least one language:
   *  nothing is carried over there. */
  mixed: string[]
  /** Lines that keep a voice of their own that differs from their subtitles'. */
  keptOwn: number
}

function hasEntry(map: Readonly<Record<string, string>> | undefined, key: string): boolean {
  return map !== undefined && Object.prototype.hasOwnProperty.call(map, key)
}

/** What the voice rules read of a target language. */
export interface VoiceLane {
  id: string
  /** The key its own cast is stored under; null reads as `""`. */
  legacyTag: string | null
}

/** One language's voices and cast, as the app shows them. */
interface VoiceView {
  tag: string
  /** The language's own stored cast. */
  own: Readonly<Record<string, string>> | undefined
  /** The voice a line is cast with here, or undefined for the default voice. */
  voiceOf(subject: CastSubject): string | undefined
  /** What a project-wide entry on a line with no other entry gives here. */
  withProjectEntry(voiceId: string, without: string | undefined): string | undefined
}

/**
 * The languages of the project through the app's own projections, in the order
 * `useProjectTts` applies them: which voices the language has (AQU-2037), then
 * its cast (AQU-2038). An entry naming a voice the language does not have, or
 * one that is gone, therefore counts exactly as little here as it does there.
 */
function voiceViews(tts: ProjectTtsSettings, lanes: readonly VoiceLane[]): VoiceView[] {
  const view = (tag: string, laneId: string | null): VoiceView => {
    const settings = laneTtsSettings(laneScopedTtsSettings(tts, laneId), tag)
    const library = new Set(getVoiceLibrary(settings).map((v) => v.id))
    return {
      tag,
      own: tts.laneCastAssignments?.[tag],
      voiceOf: (subject) => {
        const id = assignedCastVoiceId(settings, subject)
        return id !== undefined && library.has(id) ? id : undefined
      },
      withProjectEntry: (voiceId, without) =>
        voiceId === NO_CAST_VOICE ? undefined : library.has(voiceId) ? voiceId : without,
    }
  }
  const views = lanes.map((lane) => view(lane.legacyTag ?? "", lane.id))
  const tags = new Set(views.map((v) => v.tag))
  // A cast stored for a language with no row, and a project with no rows at all.
  for (const tag of [...Object.keys(tts.laneCastAssignments ?? {}), ...(lanes.length === 0 ? [""] : [])]) {
    if (tags.has(tag)) continue
    tags.add(tag)
    views.push(view(tag, null))
  }
  return views
}

/**
 * The cast entries that make each Dub line speak in the voice its subtitles
 * have, once the line carries its inherited character. Judged language by
 * language, as the app resolves a voice there (`voiceViews`):
 *
 *  - A Dub line with an entry of its own keeps it. A project-wide one holds in
 *    every language; one language's holds in that language.
 *  - An entry is written only where the line would otherwise sound different.
 *    A subtitle whose own entry repeats its character's voice needs none, so
 *    an episode cast by character adds nothing.
 *  - A deliberate "no voice" on the subtitle is carried over as "no voice".
 *  - Several subtitles under one heard line: their voice only if they all have
 *    the same one. Otherwise nothing is guessed: the line keeps its
 *    character's voice and is reported. One with no voice at all still takes
 *    the voice they share project-wide, if they do.
 *  - A Dub line that names another character than its subtitles speaks as its
 *    own character (Q106: a disagreement goes the Dub's way). Where only the
 *    Dub line is named, its character's voice stands if it has one.
 *
 * A project-wide pick is copied project-wide, so a language added later hears
 * it too, unless that would change a language where the rules above leave the
 * line alone. Everything else is an entry in the one language's own cast.
 */
export function planLineVoices(
  tts: ProjectTtsSettings | undefined,
  { dubLines, textForCue, subtitles }: EpisodeLines,
  inherited: readonly InheritedCharacter[],
  lanes: readonly VoiceLane[],
): LineVoicePlan {
  const plan: LineVoicePlan = { entries: [], voicedBefore: 0, voicedAfter: 0, mixed: [], keptOwn: 0 }
  if (!tts) return plan
  const project = tts.castAssignments ?? {}
  const voiceIds = new Set(getVoiceLibrary(tts).map((v) => v.id))
  const views = voiceViews(tts, lanes)
  const projectWide: ProjectTtsSettings = { castAssignments: project }
  const newName = new Map(inherited.map((c) => [c.cellId, c.castName]))

  for (const line of dubLines) {
    const castName = castNameOf({ id: line.id, castName: newName.get(line.id) ?? castNameOf(line) })
    const named = { id: line.id, castName }
    const linked = (textForCue.get(line.id) ?? [])
      .map((id) => subtitles.get(id))
      .filter((c): c is EpisodeLine => c !== undefined)
    const names = linked.map(castNameOf)
    const otherCharacter = castName !== null && names.some((name) => name !== null && name !== castName)
    const onlyDubNamed = castName !== null && names.includes(null)
    const ownProject = hasEntry(project, line.id)

    const states = views.map((view) => {
      const now = view.voiceOf(named)
      const heard = new Set(linked.map((c) => view.voiceOf(c)))
      const own = ownProject || hasEntry(view.own, line.id)
      const [wanted] = heard
      return {
        view, now, wanted, own,
        mixed: !own && !otherCharacter && heard.size > 1,
        /** The rules let the line take its subtitles' voice here. */
        follows: !own && !otherCharacter && heard.size === 1 && !(onlyDubNamed && now !== undefined),
        differs: heard.size === 1 && wanted !== now,
        after: now,
      }
    })

    // The project-wide voice, where all the subtitles have the same one.
    const [pick, ...otherPicks] = new Set(
      linked.map((c) => (hasEntry(project, c.id) ? project[c.id] : assignedCastVoiceId(projectWide, c))),
    )
    if (pick !== undefined && otherPicks.length === 0 && !ownProject && !otherCharacter
      && (pick === NO_CAST_VOICE || voiceIds.has(pick))) {
      const now = assignedCastVoiceId(projectWide, named)
      const needed = now !== (pick || undefined) && !(onlyDubNamed && now !== undefined)
      const disturbs = states.some((s) => !s.follows && !s.own && !(s.mixed && s.now === undefined)
        && s.view.withProjectEntry(pick, s.now) !== s.now)
      if (needed && !disturbs) {
        plan.entries.push({ cellId: line.id, lane: null, voiceId: pick })
        for (const s of states) if (!s.own) s.after = s.view.withProjectEntry(pick, s.now)
      }
    }
    // Then each language that still sounds different. Languages that share a
    // tag share a cast, so they only take a voice they agree on.
    for (const tag of new Set(states.map((s) => s.view.tag))) {
      const same = states.filter((s) => s.view.tag === tag)
      const { wanted } = same[0]
      if (!same.some((s) => s.after !== s.wanted) || !same.every((s) => s.follows && s.wanted === wanted)) continue
      plan.entries.push({ cellId: line.id, lane: tag, voiceId: wanted ?? NO_CAST_VOICE })
      for (const s of same) s.after = wanted
    }

    if (views.some((view) => view.voiceOf(line) !== undefined)) plan.voicedBefore += 1
    if (states.some((s) => s.after !== undefined)) plan.voicedAfter += 1
    if (states.some((s) => s.mixed)) plan.mixed.push(line.id)
    if (states.some((s) => s.own && s.differs)) plan.keptOwn += 1
  }
  return plan
}

const TARGET_LANES_SQL = `SELECT id, legacy_tag FROM lanes
   WHERE project_id = ? AND role = 'target' ORDER BY position, id`

type EpisodePair = { subtitlesId: string; dubId: string }

/** Every episode's lines, by its Dub file. */
async function loadAllEpisodeLines(db: AquillaDb, projectId: string, pairs: readonly EpisodePair[]) {
  const lines = new Map<string, EpisodeLines>()
  for (const pair of pairs) lines.set(pair.dubId, await loadEpisodeLines(db, projectId, pair))
  return lines
}

/** Each episode's line voices, and the voice settings they were judged on. */
async function readLineVoices(db: AquillaDb, projectId: string, episodes: ReadonlyMap<string, EpisodeLines>) {
  const { settings } = await loadProjectSettings(db, projectId)
  const tts = settings.ttsSettings as ProjectTtsSettings | undefined
  const rows = await db.prepare(TARGET_LANES_SQL).bind(projectId).all<{ id: string; legacy_tag: string | null }>()
  const lanes = rows.results.map((r) => ({ id: r.id, legacyTag: r.legacy_tag }))
  const plans = new Map<string, LineVoicePlan>()
  for (const [dubId, lines] of episodes) {
    plans.set(dubId, planLineVoices(tts, lines, planInheritedCharacters(lines), lanes))
  }
  return { tts, plans }
}

export async function loadLineVoices(
  db: AquillaDb,
  projectId: string,
  pairs: readonly EpisodePair[],
): Promise<Map<string, LineVoicePlan>> {
  return (await readLineVoices(db, projectId, await loadAllEpisodeLines(db, projectId, pairs))).plans
}

/**
 * Add the line voices to the project's cast, all of them or none.
 *
 * One transaction that locks the settings row FIRST and plans after. Every
 * writer of the cast touches that row before the cast's own rows, so while
 * this runs nobody else's pick can land between the plan and the write: one
 * made before is in the plan and kept, one made during waits and lands on top.
 * An entry that exists is never replaced (`keep`).
 *
 * The lines themselves are read before the lock, so that a project with many
 * episodes does not make everyone's settings saves wait for them. They may be
 * a moment old: the lock would not hold them still anyway, since naming a
 * line or pairing it does not touch the settings row. A line renamed or
 * re-paired in that moment gets the voice it would have had just before.
 *
 * The version goes up by TWO. A whole-document save (`updateProjectSettingsShared`)
 * that loaded version N guards its cast rows with "the row is at N + 1 and
 * holds my JSON", and an entry written here changes the version but not the
 * JSON. At N + 1 such a save would lose its version check and still write its
 * older cast over these entries; at N + 2 it writes nothing and is told to
 * reload. That hole is fixed in the app on its own branch
 * (sam/fix-refused-save-overwrites-voices), after which + 1 would do. The + 2
 * stays because this script may run against workers without the fix.
 *
 * Entries are rows (AQU-2940), so the size of the cast does not count toward
 * the 1 MB limit of AQU-2125. The limit on their number is still checked, as
 * the app's own edit route does.
 */
export async function writeLineVoices(
  db: AquillaDb,
  projectId: string,
  pairs: readonly { subtitlesId: string; dubId: string }[],
): Promise<number> {
  if (!db.transaction) throw new Error("writing line voices needs a database handle with transactions")
  const episodes = await loadAllEpisodeLines(db, projectId, pairs)
  const before = await readLineVoices(db, projectId, episodes)
  if ([...before.plans.values()].every((p) => p.entries.length === 0)) return 0
  // A project whose cast is still inside the settings document moves to rows
  // first, as it does on its first edit in the app. That changes where the
  // cast is stored, not what it says.
  await migrateProjectTts(db, projectId)
  return db.transaction(async (tx) => {
    await tx.prepare(`SELECT version FROM project_settings WHERE project_id = ? FOR UPDATE`).bind(projectId).first()
    const { tts, plans } = await readLineVoices(tx, projectId, episodes)
    const entries = [...plans.values()].flatMap((p) => p.entries)
    if (entries.length === 0) return 0
    const next = applyTtsOps(tts, entries.map((e): TtsOp => e.lane === null
      ? { op: "entry.put", map: "castAssignments", key: e.cellId, value: e.voiceId }
      : { op: "entry.put", map: "laneCastAssignments", lane: e.lane, key: e.cellId, value: e.voiceId }))
    const over = ttsSettingsGrowthProblem(tts, next)
    if (over) throw new Error(over.message)

    const changes = [...new Set(entries.map((e) => e.lane))].map((lane): TtsRowChange => ({
      kind: "entries.put",
      map: lane === null ? "castAssignments" : "laneCastAssignments",
      lane: lane ?? "",
      entries: entries.filter((e) => e.lane === lane).map((e) => [e.cellId, e.voiceId]),
      keep: true,
    }))
    await tx.prepare(
      `UPDATE project_settings SET version = version + 2, updated_at = CURRENT_TIMESTAMP, updated_by = 0
        WHERE project_id = ?`,
    ).bind(projectId).run()
    for (const stmt of ttsRowStmts(tx, projectId, changes)) await stmt.run()
    return entries.length
  })
}

/** Every name these files have been given, from the event log. */
export const FILE_NAMES_SQL = (n: number): string => `SELECT file_id, payload::jsonb ->> 'name' AS name
    FROM events
   WHERE project_id = ? AND file_id IN (${placeholders(n)}) AND kind IN ('file.create', 'file.rename')`

/**
 * The Dubs that are past their conversion: the log shows them named "… · Dub"
 * at some point, by an earlier run of this script or by the app when the file
 * was imported. The log keeps that whatever either file is called now.
 */
export async function loadConvertedDubs(
  db: AquillaDb,
  projectId: string,
  pairs: readonly { subtitlesId: string; dubId: string }[],
): Promise<Set<string>> {
  if (pairs.length === 0) return new Set()
  const { results } = await db
    .prepare(FILE_NAMES_SQL(pairs.length))
    .bind(projectId, ...pairs.map((p) => p.dubId))
    .all<{ file_id: string; name: string | null }>()
  return new Set(results.filter((r) => isDubName(r.name)).map((r) => r.file_id))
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
  opts: { voicesForConverted?: boolean } = {},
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
    notChecked: [],
    renames: [],
    characters: [],
    references: [],
    voices: [],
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

    const convertedBefore = isDubName(cue.name) || (holdings.converted?.has(cue.id) ?? false)
    const inStorage = [anchor, cue].filter((f) => f.source_virtual)
    if (inStorage.length > 0 && convertedBefore) {
      plan.notChecked.push({
        fileId: cue.id,
        name: cue.name,
        detail: "already looks like a Dub; its characters, references and voices were not checked, " +
          "because its lines are kept in file storage",
      })
      continue
    }
    if (inStorage.length > 0) {
      plan.refused.push({
        fileId: cue.id,
        name: cue.name,
        reason: "lines-in-storage",
        detail: `the lines of ${inStorage.map((f) => `"${f.name}"`).join(" and ")} are kept in file storage, which this script ` +
          `cannot read, so it cannot see who speaks them; neither file is changed`,
      })
      continue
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
    const voices = holdings.voices?.get(cue.id) ?? null
    const status = subBecomes || dubBecomes || referenceWrites.length > 0 ? "convert" : "already-converted"
    const carriesVoices = opts.voicesForConverted === true || !convertedBefore
    if (voices?.entries.length && carriesVoices) plan.voices.push({ fileId: cue.id, entries: voices.entries })
    plan.episodes.push({
      status,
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
      voices,
      voicesHeldBack: !carriesVoices,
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

function formatLineVoices(voices: LineVoicePlan, heldBack: boolean): string[] {
  const lines = new Set(voices.entries.map((e) => e.cellId)).size
  const noVoice = voices.entries.filter((e) => e.voiceId === NO_CAST_VOICE).length
  const perLanguage = voices.entries.filter((e) => e.lane !== null).length
  const counts = `${n(voices.entries.length, "entry", "entries")}: ${voices.entries.length - perLanguage} project-wide, ` +
    `${perLanguage} for one language, ${noVoice} of them "no voice"`
  const out = [
    lines === 0
      ? `    Voices          → no line voice to take from the subtitles`
      : heldBack
        ? `    Voices          → ${n(lines, "heard line")} without the voice picked on their subtitles (${counts}); not written, add --voices to write them`
        : `    Voices          → ${n(lines, "heard line")} take the voice picked on their subtitles (${counts})`,
    `                      heard lines with a voice: ${voices.voicedBefore} now` +
      (lines > 0 && heldBack ? "" : `, ${voices.voicedAfter} after`),
  ]
  if (voices.keptOwn > 0) out.push(`                      ${n(voices.keptOwn, "line")} keep a different voice of their own`)
  if (voices.mixed.length > 0) {
    out.push(`                      ${n(voices.mixed.length, "line")} with subtitles in different voices in at least one language, not guessed there: ` +
      voices.mixed.slice(0, 10).join(", ") + (voices.mixed.length > 10 ? ", … (all in the --out file)" : ""))
  }
  return out
}

export function formatProjectPlan(plan: ProjectConversionPlan, opts: { attempted?: boolean } = {}): string {
  const out: string[] = []
  out.push(`${plan.projectName ?? "(unnamed)"} (${plan.projectId})`)
  for (const ep of plan.episodes) {
    const { subtitles: s, dub: d } = ep
    const arrow = (to: string | null) => (to ? `→ "${to}"` : "→ already named so, unchanged")
    out.push(`  Episode "${episodeBaseName(s.name)}"${ep.status === "convert" ? "" : ep.voices?.entries.length && !ep.voicesHeldBack ? " — already converted, line voices only" : " — already converted, skipped"}`)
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
    if (ep.voices) out.push(...formatLineVoices(ep.voices, ep.voicesHeldBack))
    out.push(
      ep.referencesToAdd > 0
        ? `    References      → ${n(ep.referencesToAdd, "reference")} added, so each file shows the other`
        : `    References      → each file already shows the other`,
    )
  }
  for (const r of plan.refused) out.push(`  CANNOT CONVERT "${r.name}" (${r.fileId}): ${r.detail}`)
  for (const d of plan.notChecked) out.push(`  "${d.name}" (${d.fileId}): ${d.detail}`)
  if (plan.episodes.length + plan.refused.length + plan.notChecked.length === 0) out.push(`  no dubbing files`)
  const characterWrites = plan.characters.reduce((sum, c) => sum + c.changes.length, 0)
  const voiceWrites = plan.voices.reduce((sum, v) => sum + v.entries.length, 0)
  if (!opts.attempted && (plan.renames.length > 0 || characterWrites > 0 || voiceWrites > 0 || plan.references.length > 0)) {
    out.push(
      `  Nothing changes until the deploy runs it for real (${n(plan.renames.length, "rename")}, ` +
        `${n(characterWrites, "character write")}, ` +
        (voiceWrites > 0 ? `${n(voiceWrites, "voice entry", "voice entries")}, ` : "") +
        `${n(plan.references.length, "reference list")} planned).`,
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
