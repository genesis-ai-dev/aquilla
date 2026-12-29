// `project_settings.ttsSettings`: the voice library and the per-line maps as
// ROWS, not as values inside the settings document. (AQU-2940; the decision is
// docs/decisions/0023-voices-and-cast-are-rows-edited-one-at-a-time.md)
//
// WHY. A cast holds one entry per line, so it grows with the project, and it
// sat inside the one settings document that every member re-reads on
// workspace open and window focus. Three projects on dev carried a cast of
// about 31,000 entries, 1.6 to 2.4 MB, over the 1 MB cap (AQU-1943), and on
// those every voice or cast save was refused: the save sent everything, so a
// one-word rename was judged on the size of a cast it never touched.
//
// WHAT MOVED. `voices` (one row per voice, `project_tts_voices`) and the four
// maps keyed per line or per link, `TTS_ENTRY_MAPS` in ./tts-ops.ts (one row
// per entry, `project_tts_entries`). The engine and the default voices are a
// handful of values and stay in the document.
//
// THE RULES ARE RECORD 0019's (docs/decisions/0019-settings-collections-move-to-rows.md):
//
// - The key never leaves the API. `loadProjectSettings` puts the rows back
//   into `ttsSettings`, so the settings GET, the whole-document save, the read
//   wall and every script see what they saw before.
// - The read is a union: the rows first, then whatever the document still
//   holds that the rows do not. A project that has not moved, and an entry
//   that cannot be a row, both read correctly. Where both hold the same voice
//   id or the same entry key, the row is the answer: a writer that put an
//   older copy of the document back (it read before a move and wrote after)
//   changes nothing a project reads, and the next edit strips the copy again.
// - A read never migrates. A project moves on its next settings save, on its
//   first per-item edit, or when an operator runs scripts/neon-move-tts-to-rows.ts.
// - The document is rewritten in the same transaction as the rows, and the
//   move does not bump `version`.
//
// THE DOCUMENT KEEPS THE SKELETON. After the move the document still has
// `voices: []` and `castAssignments: {}` where they were. That keeps three
// things true at once: a key is never silently dropped (rule 5 of 0019), the
// keys of `ttsSettings` come back in the order they were stored, and "this
// lane has a cast map, and it is empty" stays different from "this lane has
// none". Entries come back in the order they were written (`seq`), which is
// the order a JavaScript object gives the same edits, so a client's copy and
// the server's stay equal as JSON. The voice wall and the role carve-outs in
// auth-worker compare by JSON text, which is why the order is kept.

import type { AquillaDb, AquillaStatement } from '../shim/postgres'
import { SETTINGS_WRITE_GUARD, SETTINGS_WRITE_MARK, newSettingsWriteMark } from './settings-write-guard'
import {
  TTS_ENTRY_MAPS,
  TTS_LANE_ENTRY_MAP,
  TTS_SETTINGS_KEY,
  TTS_VOICES_KEY,
  applyTtsOps,
  carriableEntry,
  carriableLaneTag,
  carriableVoiceId,
  compactTtsOps,
  isPlainObject,
  type TtsEntryMap,
  type TtsOp,
} from './tts-ops'

/** One voice that can be a row. `voice` is the object exactly as given. */
export interface TtsVoiceRow {
  /**
   * What the row is stored under: the voice's id, or for a second voice with
   * an id already taken, the id and a counter (`twinKey`). Every voice with a
   * usable id is a row, so a library keeps its order, twins included.
   */
  key: string
  id: string
  voice: Record<string, unknown>
}

/**
 * The row key of the `n`th further voice with one id. U+0001 cannot occur in
 * an id that is carried as a row (`plainRowKey`), so it cannot collide.
 */
function twinKey(id: string, n: number): string {
  return n === 0 ? id : `${id}${String.fromCharCode(1)}${n}`
}

/** The entries of one map (and, for the lane map, one lane), in order. */
export interface TtsEntryGroup {
  map: TtsEntryMap
  /** Lane tag for `laneCastAssignments` (`''` is the default lane); `''` otherwise. */
  lane: string
  entries: [string, unknown][]
}

/** What the rows of one project say. */
export interface TtsRows {
  voices: Record<string, unknown>[]
  groups: TtsEntryGroup[]
}

export interface TtsSplit {
  /** What the document keeps: every other key, and what could not be a row. */
  document: Record<string, unknown>
  voices: TtsVoiceRow[]
  groups: TtsEntryGroup[]
}

function fromEntries(entries: Iterable<readonly [string, unknown]>): Record<string, unknown> {
  return Object.fromEntries(entries) as Record<string, unknown>
}

function isEntryMap(key: string): key is TtsEntryMap {
  return (TTS_ENTRY_MAPS as readonly string[]).includes(key)
}

function splitEntries(
  map: TtsEntryMap,
  lane: string,
  raw: Record<string, unknown>,
  groups: TtsEntryGroup[],
): Record<string, unknown> {
  const carried: [string, unknown][] = []
  const left: [string, unknown][] = []
  for (const [key, value] of Object.entries(raw)) {
    if (carriableEntry(map, key, value)) carried.push([key, value])
    else left.push([key, value])
  }
  if (carried.length > 0) groups.push({ map, lane, entries: carried })
  return fromEntries(left)
}

/**
 * Sort a `ttsSettings` value into what becomes rows and what the document
 * keeps. Returns null for a value that is not an object: that is not this
 * module's to interpret, and it is stored exactly as given.
 *
 * Nothing is dropped. A voice without a usable id, a cast entry that is not a
 * voice id: each stays in the document under its own key and keeps being read
 * from there. A second voice with an id already seen is a row like the first
 * (`twinKey`), in its place.
 */
export function splitTtsSettings(tts: unknown): TtsSplit | null {
  if (!isPlainObject(tts)) return null
  const voices: TtsVoiceRow[] = []
  const groups: TtsEntryGroup[] = []
  const document: [string, unknown][] = []
  for (const [key, value] of Object.entries(tts)) {
    if (key === TTS_VOICES_KEY && Array.isArray(value)) {
      const seen = new Map<string, number>()
      const left: unknown[] = []
      for (const raw of value) {
        const id = carriableVoiceId(raw)
        if (id === null) {
          left.push(raw)
          continue
        }
        const nth = seen.get(id) ?? 0
        seen.set(id, nth + 1)
        voices.push({ key: twinKey(id, nth), id, voice: raw as Record<string, unknown> })
      }
      document.push([key, left])
      continue
    }
    if (isEntryMap(key) && isPlainObject(value)) {
      if (key !== TTS_LANE_ENTRY_MAP) {
        document.push([key, splitEntries(key, '', value, groups)])
        continue
      }
      const lanes: [string, unknown][] = []
      for (const [tag, cast] of Object.entries(value)) {
        if (carriableLaneTag(tag) && isPlainObject(cast)) lanes.push([tag, splitEntries(key, tag, cast, groups)])
        else lanes.push([tag, cast])
      }
      document.push([key, fromEntries(lanes)])
      continue
    }
    document.push([key, value])
  }
  return { document: fromEntries(document), voices, groups }
}

/** Does this stored `ttsSettings` still hold anything that belongs in rows? */
export function ttsDocumentHoldsRows(tts: unknown): boolean {
  const split = splitTtsSettings(tts)
  return split !== null && (split.voices.length > 0 || split.groups.length > 0)
}

function groupKey(map: string, lane: string): string {
  return `${map}\u0000${lane}`
}

function mergeEntries(rows: readonly [string, unknown][], blob: unknown): Record<string, unknown> {
  if (!isPlainObject(blob)) return fromEntries(rows)
  const seen = new Set(rows.map(([key]) => key))
  return fromEntries([...rows, ...Object.entries(blob).filter(([key]) => !seen.has(key))])
}

/**
 * What a project reads for `ttsSettings`: the rows first, then anything still
 * in the document that the rows do not carry.
 *
 * With no rows this returns `document` itself, so a project that has not
 * moved, and one that has no voices at all, read exactly what is stored.
 *
 * What cannot be a row reads AFTER what can: a voice with no id that sat in
 * the middle of the library reads at its end once the project has moved. The
 * set of voices, and what every line resolves to, is the same.
 *
 * A voice in the document whose id a row already has is NOT read: it is an
 * older copy of that row (see the header), and reading it would show every
 * voice twice.
 */
export function mergeTtsSettings(document: unknown, rows: TtsRows | null): unknown {
  if (!rows || (rows.voices.length === 0 && rows.groups.length === 0)) return document
  // A stored value that is neither absent nor an object is not ours to merge.
  if (document != null && !isPlainObject(document)) return document
  const base = isPlainObject(document) ? document : {}
  const groups = new Map(rows.groups.map((group) => [groupKey(group.map, group.lane), group]))
  const rowIds = new Set(rows.voices.map((voice) => carriableVoiceId(voice)))
  const mergedVoices = (blob: unknown): unknown[] => [
    ...rows.voices,
    ...(Array.isArray(blob) ? (blob as unknown[]) : []).filter((voice) => {
      const id = carriableVoiceId(voice)
      return id === null || !rowIds.has(id)
    }),
  ]
  const mergedLanes = (blob: unknown): Record<string, unknown> => {
    const stored = isPlainObject(blob) ? Object.entries(blob) : []
    const out: [string, unknown][] = stored.map(([tag, cast]) => {
      const group = groups.get(groupKey(TTS_LANE_ENTRY_MAP, tag))
      return [tag, group ? mergeEntries(group.entries, cast) : cast]
    })
    const have = new Set(stored.map(([tag]) => tag))
    for (const group of rows.groups) {
      if (group.map !== TTS_LANE_ENTRY_MAP || have.has(group.lane)) continue
      out.push([group.lane, fromEntries(group.entries)])
    }
    return fromEntries(out)
  }

  const out: [string, unknown][] = []
  const placed = new Set<string>()
  for (const [key, value] of Object.entries(base)) {
    placed.add(key)
    if (key === TTS_VOICES_KEY) {
      out.push([key, rows.voices.length > 0 ? mergedVoices(value) : value])
    } else if (key === TTS_LANE_ENTRY_MAP) {
      const any = rows.groups.some((group) => group.map === TTS_LANE_ENTRY_MAP)
      out.push([key, any ? mergedLanes(value) : value])
    } else if (isEntryMap(key)) {
      const group = groups.get(groupKey(key, ''))
      out.push([key, group ? mergeEntries(group.entries, value) : value])
    } else {
      out.push([key, value])
    }
  }
  // Rows for a key the document does not have: the first voice or the first
  // cast entry of a project was written through the per-item route.
  if (!placed.has(TTS_VOICES_KEY) && rows.voices.length > 0) out.push([TTS_VOICES_KEY, mergedVoices(undefined)])
  for (const map of TTS_ENTRY_MAPS) {
    if (placed.has(map)) continue
    if (map === TTS_LANE_ENTRY_MAP) {
      if (rows.groups.some((group) => group.map === map)) out.push([map, mergedLanes(undefined)])
      continue
    }
    const group = groups.get(groupKey(map, ''))
    if (group) out.push([map, fromEntries(group.entries)])
  }
  return fromEntries(out)
}

/**
 * Postgres 42P01 ("undefined table"), however the driver in use surfaces it.
 * Readers of the voice rows catch exactly this and fall back to the document:
 * a worker may be deployed before migration 0226 is applied, and a project
 * cannot have rows in a table that is not there, so the document is then the
 * whole answer. Nothing else is caught: a transient error read as "no table"
 * would read a moved project's voices as absent.
 */
export function isUndefinedTableError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  if (code === '42P01') return true
  const message = err instanceof Error ? err.message : String(err)
  return /relation .* does not exist/i.test(message)
}

function parsed(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * The rows the reader's two aggregates handed back, or null when there is no
 * usable aggregate: a caller that did not select them, a test double, or a
 * project with no rows. Null means "read the document", never "this project
 * has no voices".
 */
export function rowsToTts(rawVoices: unknown, rawEntries: unknown): TtsRows | null {
  const voiceList = parsed(rawVoices)
  const voices: Record<string, unknown>[] = []
  if (Array.isArray(voiceList)) {
    for (const voice of voiceList) if (carriableVoiceId(voice) !== null) voices.push(voice as Record<string, unknown>)
  }
  const groupList = parsed(rawEntries)
  const groups: TtsEntryGroup[] = []
  if (Array.isArray(groupList)) {
    for (const raw of groupList) {
      if (!isPlainObject(raw)) continue
      const map = raw.m
      const lane = raw.l
      if (typeof map !== 'string' || !isEntryMap(map) || typeof lane !== 'string' || !isPlainObject(raw.e)) continue
      const entries = Object.entries(raw.e)
      if (entries.length > 0) groups.push({ map, lane, entries })
    }
  }
  return voices.length > 0 || groups.length > 0 ? { voices, groups } : null
}

/**
 * The SQL `loadProjectSettings` selects beside the settings row: a project's
 * voices and its per-line entries as two correlated aggregates, so reading
 * them costs no extra round-trip.
 *
 * `json`, not `jsonb`, everywhere: `jsonb` sorts the keys of every object,
 * and both the order of a voice's own keys and the order of a map's entries
 * are compared as JSON text further up (see the header). No `?` operator
 * either: the Postgres shim rewrites every `?` into a bind parameter
 * (`db/shim/postgres.ts`).
 */
export const TTS_ROWS_SELECT = `(
    SELECT json_agg(v.voice ORDER BY v.sort_index, v.voice_id)
      FROM project_tts_voices v
     WHERE v.project_id = ps.project_id
  ) AS tts_voices,
  (
    SELECT json_agg(json_build_object('m', g.map, 'l', g.lane_tag, 'e', g.entries) ORDER BY g.first_seq)
      FROM (
        SELECT e.map, e.lane_tag, MIN(e.seq) AS first_seq,
               json_object_agg(e.entry_key, e.value ORDER BY e.seq) AS entries
          FROM project_tts_entries e
         WHERE e.project_id = ps.project_id
         GROUP BY e.map, e.lane_tag
      ) g
  ) AS tts_entries`

/** One set-based change to a project's rows. Each is one or two statements. */
export type TtsRowChange =
  /** Make these the project's whole library, in this order. */
  | { kind: 'voices.replace'; voices: TtsVoiceRow[] }
  /**
   * Add each voice after the ones already there, or replace it in place.
   * `keep` leaves a voice that is already a row as it is (the move: a row is
   * never older than the document it is being moved out of).
   */
  | { kind: 'voices.put'; voices: TtsVoiceRow[]; keep?: boolean }
  /** Delete every voice with one of these ids, a twin included. */
  | { kind: 'voices.delete'; ids: string[] }
  /** Delete the twins of these ids and keep the voice stored under the id itself. */
  | { kind: 'voices.untwin'; ids: string[] }
  | { kind: 'voices.order'; ids: string[] }
  /** Delete every entry of every map. */
  | { kind: 'entries.clear' }
  /** Delete every entry of one map (and lane). */
  | { kind: 'entries.drop'; map: TtsEntryMap; lane: string }
  | { kind: 'entries.put'; map: TtsEntryMap; lane: string; entries: [string, unknown][]; keep?: boolean }
  | { kind: 'entries.delete'; map: TtsEntryMap; lane: string; keys: string[] }

/**
 * The statements for `changes`, to run in ONE batch with the settings-row
 * write that goes with them.
 *
 * `guardSql` / `guardBind` are the caller's "my settings write went through"
 * condition (see ./settings-write-guard.ts). Every
 * statement carries it, so a write that lost its race changes no row.
 *
 * Each change is set-based: the items travel as ONE JSON parameter and
 * Postgres unpacks them. A cast of 31,000 entries is one statement, not
 * 31,000, which is the difference from the living-memory rows of 0019, where
 * a save that changes the collection is one statement per entry.
 */
/** Voices as the one JSON parameter a statement unpacks: row key and voice. */
function keyedVoices(voices: readonly TtsVoiceRow[]): string {
  return JSON.stringify(voices.map((row) => ({ k: row.key, v: row.voice })))
}

export function ttsRowStmts(
  db: AquillaDb,
  projectId: string,
  changes: readonly TtsRowChange[],
  guardSql: string = 'TRUE',
  guardBind: readonly unknown[] = [],
): AquillaStatement[] {
  const stmts: AquillaStatement[] = []
  for (const change of changes) {
    switch (change.kind) {
      case 'voices.replace':
        stmts.push(
          db
            .prepare(`DELETE FROM project_tts_voices WHERE project_id = ? AND ${guardSql}`)
            .bind(projectId, ...guardBind),
        )
        if (change.voices.length > 0) {
          stmts.push(
            db
              .prepare(
                `INSERT INTO project_tts_voices (project_id, voice_id, sort_index, voice)
                 SELECT ?, v.value ->> 'k', (v.ord - 1)::int, v.value -> 'v'
                   FROM json_array_elements(?::text::json) WITH ORDINALITY AS v(value, ord)
                  WHERE ${guardSql}
                  ORDER BY v.ord
                 ON CONFLICT (project_id, voice_id) DO UPDATE SET
                   sort_index = excluded.sort_index,
                   voice      = excluded.voice`,
              )
              .bind(projectId, keyedVoices(change.voices), ...guardBind),
          )
        }
        break
      case 'voices.put':
        if (change.voices.length === 0) break
        stmts.push(
          db
            .prepare(
              `INSERT INTO project_tts_voices (project_id, voice_id, sort_index, voice)
               SELECT ?, v.value ->> 'k',
                      (SELECT COALESCE(MAX(x.sort_index) + 1, 0)
                         FROM project_tts_voices x WHERE x.project_id = ?) + (v.ord - 1)::int,
                      v.value -> 'v'
                 FROM json_array_elements(?::text::json) WITH ORDINALITY AS v(value, ord)
                WHERE ${guardSql}
                ORDER BY v.ord
               ON CONFLICT (project_id, voice_id) ${
                 change.keep ? 'DO NOTHING' : 'DO UPDATE SET voice = excluded.voice'
               }`,
            )
            .bind(projectId, projectId, keyedVoices(change.voices), ...guardBind),
        )
        break
      case 'voices.delete':
        if (change.ids.length === 0) break
        stmts.push(
          db
            .prepare(
              `DELETE FROM project_tts_voices
                WHERE project_id = ?
                  AND (voice ->> 'id') IN (SELECT json_array_elements_text(?::text::json))
                  AND ${guardSql}`,
            )
            .bind(projectId, JSON.stringify(change.ids), ...guardBind),
        )
        break
      case 'voices.untwin':
        if (change.ids.length === 0) break
        stmts.push(
          db
            .prepare(
              `DELETE FROM project_tts_voices
                WHERE project_id = ?
                  AND voice_id <> (voice ->> 'id')
                  AND (voice ->> 'id') IN (SELECT json_array_elements_text(?::text::json))
                  AND ${guardSql}`,
            )
            .bind(projectId, JSON.stringify(change.ids), ...guardBind),
        )
        break
      case 'voices.order':
        if (change.ids.length === 0) break
        // Move every voice past the named ones, then number the named ones
        // from zero. A voice the list does not name keeps its place among the
        // others, after them.
        stmts.push(
          db
            .prepare(
              `UPDATE project_tts_voices SET sort_index = sort_index + ?
                WHERE project_id = ? AND ${guardSql}`,
            )
            .bind(change.ids.length, projectId, ...guardBind),
          db
            .prepare(
              `UPDATE project_tts_voices v SET sort_index = (o.ord - 1)::int
                 FROM json_array_elements_text(?::text::json) WITH ORDINALITY AS o(id, ord)
                WHERE v.project_id = ? AND v.voice_id = o.id AND ${guardSql}`,
            )
            .bind(JSON.stringify(change.ids), projectId, ...guardBind),
        )
        break
      case 'entries.clear':
        stmts.push(
          db
            .prepare(`DELETE FROM project_tts_entries WHERE project_id = ? AND ${guardSql}`)
            .bind(projectId, ...guardBind),
        )
        break
      case 'entries.drop':
        stmts.push(
          db
            .prepare(
              `DELETE FROM project_tts_entries
                WHERE project_id = ? AND map = ? AND lane_tag = ? AND ${guardSql}`,
            )
            .bind(projectId, change.map, change.lane, ...guardBind),
        )
        break
      case 'entries.put':
        if (change.entries.length === 0) break
        // `seq` is assigned in the order the entries come, so they read back
        // in the order they were written. An entry that already exists keeps
        // its `seq`: a changed key keeps its place, as it does in an object.
        stmts.push(
          db
            .prepare(
              `INSERT INTO project_tts_entries (project_id, map, lane_tag, entry_key, value)
               SELECT ?, ?, ?, e.key, e.value
                 FROM json_each(?::text::json) WITH ORDINALITY AS e(key, value, ord)
                WHERE ${guardSql}
                ORDER BY e.ord
               ON CONFLICT (project_id, map, lane_tag, entry_key) ${
                 change.keep ? 'DO NOTHING' : 'DO UPDATE SET value = excluded.value'
               }`,
            )
            .bind(projectId, change.map, change.lane, JSON.stringify(fromEntries(change.entries)), ...guardBind),
        )
        break
      case 'entries.delete':
        if (change.keys.length === 0) break
        stmts.push(
          db
            .prepare(
              `DELETE FROM project_tts_entries
                WHERE project_id = ? AND map = ? AND lane_tag = ?
                  AND entry_key IN (SELECT json_array_elements_text(?::text::json))
                  AND ${guardSql}`,
            )
            .bind(projectId, change.map, change.lane, JSON.stringify(change.keys), ...guardBind),
        )
        break
    }
  }
  return stmts
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The row changes that turn the rows of `before` into the rows of `after`. */
function diffSplits(before: TtsSplit | null, after: TtsSplit): TtsRowChange[] {
  const changes: TtsRowChange[] = []
  const wasVoices = before?.voices ?? []
  if (!sameJson(wasVoices.map((row) => row.voice), after.voices.map((row) => row.voice))) {
    // The same voices in the same places: write the ones that changed. A
    // voice added, removed or moved rewrites the library, which is one
    // statement and at most a few thousand rows.
    const samePlaces = wasVoices.length === after.voices.length
      && wasVoices.every((row, index) => row.key === after.voices[index]?.key)
    if (samePlaces) {
      const changed = after.voices.filter((row, index) => !sameJson(row.voice, wasVoices[index]?.voice))
      changes.push({ kind: 'voices.put', voices: changed })
    } else {
      changes.push({ kind: 'voices.replace', voices: after.voices })
    }
  }
  const was = new Map((before?.groups ?? []).map((group) => [groupKey(group.map, group.lane), group]))
  const now = new Set<string>()
  for (const group of after.groups) {
    const key = groupKey(group.map, group.lane)
    now.add(key)
    const old = was.get(key)
    if (!old) {
      changes.push({ kind: 'entries.put', map: group.map, lane: group.lane, entries: group.entries })
      continue
    }
    if (sameJson(old.entries, group.entries)) continue
    const oldValues = new Map(old.entries)
    const kept = new Set<string>()
    const puts: [string, unknown][] = []
    for (const [entryKey, value] of group.entries) {
      kept.add(entryKey)
      if (oldValues.has(entryKey) && sameJson(oldValues.get(entryKey), value)) continue
      puts.push([entryKey, value])
    }
    const gone = old.entries.map(([entryKey]) => entryKey).filter((entryKey) => !kept.has(entryKey))
    if (gone.length > 0) changes.push({ kind: 'entries.delete', map: group.map, lane: group.lane, keys: gone })
    if (puts.length > 0) changes.push({ kind: 'entries.put', map: group.map, lane: group.lane, entries: puts })
  }
  for (const [key, group] of was) {
    if (!now.has(key)) changes.push({ kind: 'entries.drop', map: group.map, lane: group.lane })
  }
  return changes
}

/** What a whole-document settings save does with `ttsSettings`. */
export type TtsSavePlan =
  | {
      /** Leave the rows as they are, and store the value as it was given. */
      kind: 'untouched'
    }
  | {
      kind: 'rows'
      /** What the document stores under the key. */
      document: Record<string, unknown>
      /** The row changes to make in the same batch. Empty when nothing moved. */
      changes: TtsRowChange[]
    }

/**
 * Decide what a whole-document settings save does with `ttsSettings`.
 *
 * `before` is the value the writer loaded (rows already merged in), `after`
 * the value being stored, and `documentHoldsRows` whether the stored document
 * still carries voices or entries that belong in rows.
 *
 * - A value that is not an object is stored as given and the rows are left
 *   alone. That includes a body with no `ttsSettings` key at all: such a save
 *   no longer deletes a project's voices, as it does not delete its
 *   living-memory entries (0019).
 * - A project that has not moved is moved by this save: its rows become
 *   exactly what `after` holds.
 * - Otherwise only what differs is written. The SPA's save echoes the whole
 *   value on every save of any setting, and an unchanged echo writes no row.
 */
export function planTtsSave(before: unknown, after: unknown, documentHoldsRows: boolean): TtsSavePlan {
  const next = splitTtsSettings(after)
  if (!next) return { kind: 'untouched' }
  if (documentHoldsRows) {
    return {
      kind: 'rows',
      document: next.document,
      changes: [
        { kind: 'voices.replace', voices: next.voices },
        { kind: 'entries.clear' },
        ...next.groups.map(
          (group): TtsRowChange => ({ kind: 'entries.put', map: group.map, lane: group.lane, entries: group.entries }),
        ),
      ],
    }
  }
  return { kind: 'rows', document: next.document, changes: diffSplits(splitTtsSettings(before), next) }
}

interface StoredSettingsRow {
  settings: string
  version: number
}

async function readStoredRow(db: AquillaDb, projectId: string): Promise<StoredSettingsRow | null> {
  return await db
    .prepare(`SELECT settings, version FROM project_settings WHERE project_id = ?`)
    .bind(projectId)
    .first<StoredSettingsRow>()
}

function parseDocument(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return isPlainObject(value) ? value : null
  } catch {
    return null
  }
}

/**
 * "The stored settings row is the moved one." Only for the move below, which
 * leaves the version alone and writes with `keep`: if another caller finished
 * the same move first, this is true and the rows it would add are already
 * there. A save must use ./settings-write-guard.ts instead.
 */
const STORED_ROW_GUARD = `EXISTS (
    SELECT 1 FROM project_settings
     WHERE project_id = ? AND version = ? AND settings = ?
  )`

function changedRows(result: { meta?: { changes?: number }; results: unknown[] } | undefined): boolean {
  if (!result) return false
  const changes = result.meta?.changes
  if (typeof changes === 'number') return changes > 0
  return result.results.length > 0
}

export interface MigrateTtsResult {
  /** True when this call wrote rows from the document. */
  migrated: boolean
  voices: number
  entries: number
  /** Voices and entries left in the document because they cannot be rows. */
  retained: number
}

function retainedCount(document: Record<string, unknown>): number {
  let count = Array.isArray(document[TTS_VOICES_KEY]) ? (document[TTS_VOICES_KEY] as unknown[]).length : 0
  for (const map of TTS_ENTRY_MAPS) {
    const value = document[map]
    if (!isPlainObject(value)) continue
    if (map !== TTS_LANE_ENTRY_MAP) {
      count += Object.keys(value).length
      continue
    }
    for (const cast of Object.values(value)) count += isPlainObject(cast) ? Object.keys(cast).length : 1
  }
  return count
}

function entryMapsOf(tts: Record<string, unknown>): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>()
  for (const map of TTS_ENTRY_MAPS) {
    const value = tts[map]
    if (!isPlainObject(value)) continue
    if (map !== TTS_LANE_ENTRY_MAP) {
      out.set(groupKey(map, ''), value)
      continue
    }
    for (const [tag, cast] of Object.entries(value)) {
      if (isPlainObject(cast)) out.set(groupKey(map, tag), cast)
    }
  }
  return out
}

/**
 * Do two `ttsSettings` values READ the same? This is the promise the move
 * makes, as a check: the same voices (the ones that can be rows in the same
 * order), the same answer for every line of every map, and every other key
 * equal. It is not JSON equality: a voice that cannot be a row (it has no
 * usable id) reads after the ones that can once a project has moved, and a
 * lane whose cast is empty may be present on one side only.
 *
 * Returns what differs, or null when they read the same. Used by the operator
 * script before and after it moves a project, and by the tests.
 */
export function ttsReadingDifference(before: unknown, after: unknown): string | null {
  if (!isPlainObject(before) || !isPlainObject(after)) {
    return sameJson(before, after) ? null : 'the value is not an object and changed'
  }
  const voices = (tts: Record<string, unknown>) => (Array.isArray(tts[TTS_VOICES_KEY]) ? (tts[TTS_VOICES_KEY] as unknown[]) : [])
  const ordered = (list: unknown[]) => JSON.stringify(list.filter((voice) => carriableVoiceId(voice) !== null))
  const bag = (list: unknown[]) => JSON.stringify(list.map((voice) => JSON.stringify(voice)).sort())
  if (bag(voices(before)) !== bag(voices(after))) return 'the voices differ'
  // Every voice with a usable id is a row and keeps its place. Only one
  // without is read from the document, after the rest.
  if (ordered(voices(before)) !== ordered(voices(after))) return 'the voices are in a different order'
  const was = entryMapsOf(before)
  const now = entryMapsOf(after)
  for (const key of new Set([...was.keys(), ...now.keys()])) {
    const a = was.get(key) ?? {}
    const b = now.get(key) ?? {}
    const name = key.replace('\u0000', ' / ').replace(/ \/ $/, '')
    if (Object.keys(a).length !== Object.keys(b).length) return `${name} has a different number of entries`
    for (const [entryKey, value] of Object.entries(a)) {
      if (!Object.prototype.hasOwnProperty.call(b, entryKey) || !sameJson(b[entryKey], value)) {
        return `${name} reads differently for ${entryKey}`
      }
    }
  }
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === TTS_VOICES_KEY || isEntryMap(key)) continue
    if (!sameJson(before[key], after[key])) return `${key} differs`
  }
  return null
}

export interface TtsMovePreview {
  voices: number
  entries: number
  /** Voices and entries that stay in the document because they cannot be rows. */
  retained: number
  documentBytesBefore: number
  documentBytesAfter: number
  /** Null when the project would read the same after the move. */
  difference: string | null
}

/**
 * What moving this project would do, without doing it: the counts, the size
 * of the settings document before and after, and whether the project would
 * read the same. Null when there is nothing to move.
 */
export async function previewProjectTtsMove(db: AquillaDb, projectId: string): Promise<TtsMovePreview | null> {
  const row = await readStoredRow(db, projectId)
  if (!row?.settings) return null
  const settings = parseDocument(row.settings)
  if (!settings) return null
  const stored = settings[TTS_SETTINGS_KEY]
  const split = splitTtsSettings(stored)
  if (!split || (split.voices.length === 0 && split.groups.length === 0)) return null
  const after = mergeTtsSettings(split.document, {
    voices: split.voices.map((voice) => voice.voice),
    groups: split.groups,
  })
  const bytes = (text: string) => new TextEncoder().encode(text).length
  return {
    voices: split.voices.length,
    entries: split.groups.reduce((sum, group) => sum + group.entries.length, 0),
    retained: retainedCount(split.document),
    documentBytesBefore: bytes(row.settings),
    documentBytesAfter: bytes(JSON.stringify({ ...settings, [TTS_SETTINGS_KEY]: split.document })),
    difference: ttsReadingDifference(stored, after),
  }
}

/** How many times a move or a document edit re-reads after losing a race. */
const WRITE_ATTEMPTS = 4

/**
 * Move a project's voices and per-line entries out of the document and into
 * rows. Shared by the operator backfill (scripts/neon-move-tts-to-rows.ts) and
 * by the per-item route, which moves a project before its first edit.
 *
 * One transaction: the document is rewritten and the rows are written
 * together, so there is no half-moved project to read. The settings row is
 * written first, as every other settings write does, so two writers always
 * take their locks in the same order. `version` is NOT bumped: a storage move
 * is not an edit, and a bump would 409 a save in flight.
 *
 * The document is rewritten by compare-and-swap on the text that was read,
 * not with `jsonb_set`. `jsonb` would re-sort the keys of the whole settings
 * document, at every depth, and a client holding the earlier read would then
 * see every nested object as changed. A swap that loses its race writes
 * nothing and reads again.
 *
 * A row that already exists is kept: the read already prefers it to the
 * document, so the move never changes what a project reads. That is also what
 * makes running it twice safe, and what repairs a document that had an older
 * copy written back over it: the copy is stripped and the rows stand.
 */
export async function migrateProjectTts(db: AquillaDb, projectId: string): Promise<MigrateTtsResult> {
  const none: MigrateTtsResult = { migrated: false, voices: 0, entries: 0, retained: 0 }
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const row = await readStoredRow(db, projectId)
    if (!row?.settings) return none
    const settings = parseDocument(row.settings)
    if (!settings) return none
    const split = splitTtsSettings(settings[TTS_SETTINGS_KEY])
    if (!split || (split.voices.length === 0 && split.groups.length === 0)) return none
    const nextJson = JSON.stringify({ ...settings, [TTS_SETTINGS_KEY]: split.document })
    const changes: TtsRowChange[] = [
      { kind: 'voices.put', voices: split.voices, keep: true },
      ...split.groups.map(
        (group): TtsRowChange => ({
          kind: 'entries.put',
          map: group.map,
          lane: group.lane,
          entries: group.entries,
          keep: true,
        }),
      ),
    ]
    const [swapped] = await db.batch([
      db
        .prepare(
          `UPDATE project_settings SET settings = ?
            WHERE project_id = ? AND version = ? AND settings = ?`,
        )
        .bind(nextJson, projectId, row.version, row.settings),
      ...ttsRowStmts(db, projectId, changes, STORED_ROW_GUARD, [projectId, row.version, nextJson]),
    ])
    if (!changedRows(swapped)) continue
    return {
      migrated: true,
      voices: split.voices.length,
      entries: split.groups.reduce((sum, group) => sum + group.entries.length, 0),
      retained: retainedCount(split.document),
    }
  }
  throw new TtsMoveRaceError(projectId)
}

/** The move lost its compare-and-swap on every attempt: other writers kept
 *  changing the document. Nothing was written, and trying again is safe. Any
 *  other error out of `migrateProjectTts` is a fault, not a race. */
export class TtsMoveRaceError extends Error {
  constructor(projectId: string) {
    super(`tts settings move for ${projectId} lost its race ${WRITE_ATTEMPTS} times`)
    this.name = 'TtsMoveRaceError'
  }
}

/**
 * Projects whose document still holds voices or per-line entries: the ones a
 * backfill has to look at. A moved project that kept something that cannot
 * be a row is listed too; the move finds nothing to do there and says so.
 */
export async function projectsWithDocumentTts(db: AquillaDb): Promise<string[]> {
  const at = (map: string) => `(ps.settings::jsonb -> '${TTS_SETTINGS_KEY}' -> '${map}')`
  const maps = TTS_ENTRY_MAPS.map((map) =>
    map === TTS_LANE_ENTRY_MAP
      ? // One map per lane. A moved project keeps each lane's tag with an
        // empty map under it, and that holds nothing.
        `EXISTS (
               SELECT 1
                 FROM jsonb_each(CASE WHEN jsonb_typeof(${at(map)}) = 'object' THEN ${at(map)} ELSE '{}'::jsonb END) lane
                WHERE lane.value NOT IN ('{}'::jsonb, 'null'::jsonb)
             )`
      : `${at(map)} NOT IN ('{}'::jsonb, 'null'::jsonb)`,
  ).join('\n            OR ')
  const rows = await db
    .prepare(
      `SELECT ps.project_id
         FROM project_settings ps
        WHERE jsonb_typeof(ps.settings::jsonb -> '${TTS_SETTINGS_KEY}') = 'object'
          AND (
               (ps.settings::jsonb -> '${TTS_SETTINGS_KEY}' -> '${TTS_VOICES_KEY}') NOT IN ('[]'::jsonb, 'null'::jsonb)
            OR ${maps}
          )
        ORDER BY ps.project_id`,
    )
    .all<{ project_id: string }>()
  return (rows.results ?? []).map((row) => row.project_id)
}

/** The row changes a list of (already compacted) ops amounts to. */
function rowChangesForOps(ops: readonly TtsOp[]): TtsRowChange[] {
  const deletedVoices: string[] = []
  const putVoices: TtsVoiceRow[] = []
  let order: string[] | null = null
  const puts = new Map<string, { map: TtsEntryMap; lane: string; entries: [string, unknown][] }>()
  const deletes = new Map<string, { map: TtsEntryMap; lane: string; keys: string[] }>()
  for (const op of ops) {
    switch (op.op) {
      case 'voice.put': {
        const id = carriableVoiceId(op.voice)
        if (id !== null) putVoices.push({ key: id, id, voice: op.voice })
        break
      }
      case 'voice.delete':
        deletedVoices.push(op.id)
        break
      case 'voices.order':
        order = op.ids
        break
      case 'entry.put': {
        const lane = op.lane ?? ''
        const key = groupKey(op.map, lane)
        const group = puts.get(key) ?? { map: op.map, lane, entries: [] }
        group.entries.push([op.key, op.value])
        puts.set(key, group)
        break
      }
      case 'entry.delete': {
        const lane = op.lane ?? ''
        const key = groupKey(op.map, lane)
        const group = deletes.get(key) ?? { map: op.map, lane, keys: [] }
        group.keys.push(op.key)
        deletes.set(key, group)
        break
      }
      default:
        break
    }
  }
  const changes: TtsRowChange[] = []
  if (deletedVoices.length > 0) changes.push({ kind: 'voices.delete', ids: deletedVoices })
  if (putVoices.length > 0) {
    changes.push({ kind: 'voices.put', voices: putVoices })
    // An op on an id is the answer for that id (`applyTtsOps`).
    changes.push({ kind: 'voices.untwin', ids: putVoices.map((row) => row.id) })
  }
  if (order) changes.push({ kind: 'voices.order', ids: order })
  for (const group of deletes.values()) changes.push({ kind: 'entries.delete', ...group })
  for (const group of puts.values()) changes.push({ kind: 'entries.put', ...group })
  return changes
}

function isDocOp(op: TtsOp): boolean {
  return op.op === 'doc.set' || op.op === 'doc.unset'
}

/**
 * The document's `ttsSettings` after `ops`: the values the document keeps
 * (the engine, a default voice) set as the ops say, and any leftover the ops
 * supersede removed.
 *
 * A leftover is an entry that could not be a row and so stayed in the
 * document, or an older copy of a voice that a writer put back there. An op
 * that names the same entry key, or the same voice id, is the newer answer
 * for it. Without this a deleted entry would come back from the document,
 * because the read is a union.
 *
 * Returns `tts` itself when nothing changes.
 */
function documentAfterOps(tts: unknown, ops: readonly TtsOp[]): unknown {
  const docOps = ops.filter(isDocOp)
  const base: unknown = docOps.length > 0 ? applyTtsOps(tts, docOps) : tts
  if (!isPlainObject(base)) return base
  const voiceIds = new Set<string>()
  const entryKeys = new Map<string, Set<string>>()
  for (const op of ops) {
    if (op.op === 'voice.put') {
      const id = carriableVoiceId(op.voice)
      if (id !== null) voiceIds.add(id)
    } else if (op.op === 'voice.delete') {
      voiceIds.add(op.id)
    } else if (op.op === 'entry.put' || op.op === 'entry.delete') {
      const key = groupKey(op.map, op.lane ?? '')
      const keys = entryKeys.get(key) ?? new Set<string>()
      keys.add(op.key)
      entryKeys.set(key, keys)
    }
  }
  let changed = false
  const without = (map: TtsEntryMap, lane: string, entries: unknown): unknown => {
    const keys = entryKeys.get(groupKey(map, lane))
    if (!keys || !isPlainObject(entries)) return entries
    const kept = Object.entries(entries).filter(([key]) => !keys.has(key))
    if (kept.length === Object.keys(entries).length) return entries
    changed = true
    return fromEntries(kept)
  }
  const out: [string, unknown][] = Object.entries(base).map(([key, value]) => {
    if (key === TTS_VOICES_KEY && Array.isArray(value) && voiceIds.size > 0) {
      const kept = value.filter((voice) => {
        const id = carriableVoiceId(voice)
        return id === null || !voiceIds.has(id)
      })
      if (kept.length !== value.length) changed = true
      return [key, kept.length === value.length ? value : kept]
    }
    if (!isEntryMap(key) || !isPlainObject(value)) return [key, value]
    if (key !== TTS_LANE_ENTRY_MAP) return [key, without(key, '', value)]
    const lanes = Object.entries(value).map(([tag, cast]): [string, unknown] => [tag, without(key, tag, cast)])
    return [key, lanes.some(([tag, cast]) => cast !== value[tag]) ? fromEntries(lanes) : value]
  })
  return changed ? fromEntries(out) : base
}

export type WriteTtsOpsResult =
  | { status: 'ok'; version: number }
  /** The document changed under every attempt. Nothing was written. */
  | { status: 'conflict' }

/**
 * Apply per-item edits to a MOVED project: the rows the ops name, and nothing
 * else. Call `migrateProjectTts` first; an edit laid over a document that
 * still holds the entries would have its deletes undone by the union read.
 *
 * The settings `version` is bumped in the same transaction. That is what
 * keeps the whole-document save honest: a client holding an older read
 * echoes an older cast, and its save must answer 409 and rebase rather than
 * write that older cast back over this edit.
 *
 * Ops that touch only rows are written UNCONDITIONALLY: no version is
 * compared, so two people casting different lines at the same moment both
 * keep their change, and two edits to one entry leave the later one. Ops that
 * change a value the document keeps (the engine, a default voice), or that
 * supersede a leftover in it (`documentAfterOps`), rewrite the document by
 * compare-and-swap, for the reason given on `migrateProjectTts`, and re-read
 * when they lose the race.
 *
 * `document` is the stored document's `ttsSettings` as the caller last read
 * it, after the move. It only decides whether the document has to be read
 * again here: when the ops leave it as it is, nothing is read at all.
 */
export async function writeTtsOps(
  db: AquillaDb,
  input: { projectId: string; ops: readonly TtsOp[]; updatedBy: number | string | null; document?: unknown },
): Promise<WriteTtsOpsResult> {
  const ops = compactTtsOps(input.ops)
  const changes = rowChangesForOps(ops)
  const rewritesDocument = ops.some(isDocOp) || documentAfterOps(input.document, ops) !== input.document

  if (!rewritesDocument) {
    const [bumped] = await db.batch<{ version: number }>([
      db
        .prepare(
          `INSERT INTO project_settings (project_id, settings, version, updated_by)
           VALUES (?, '{}', 1, ?)
           ON CONFLICT (project_id) DO UPDATE SET
             version    = project_settings.version + 1,
             updated_at = CURRENT_TIMESTAMP,
             updated_by = excluded.updated_by
           RETURNING version`,
        )
        .bind(input.projectId, input.updatedBy),
      ...ttsRowStmts(db, input.projectId, changes),
    ])
    return { status: 'ok', version: Number(bumped?.results[0]?.version ?? 0) }
  }

  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const row = await readStoredRow(db, input.projectId)
    const settings = row?.settings ? parseDocument(row.settings) : {}
    // A stored document that does not parse is repaired by a whole save, not
    // by an edit to one key of it.
    if (!settings) return { status: 'conflict' }
    const nextTts = documentAfterOps(settings[TTS_SETTINGS_KEY], ops)
    // No `ttsSettings` and nothing to put in it: the key stays absent.
    const nextJson = JSON.stringify(
      nextTts === undefined ? settings : { ...settings, [TTS_SETTINGS_KEY]: nextTts },
    )
    const version = row?.version ?? 0
    const newVersion = version + 1
    const mark = newSettingsWriteMark()
    const head = row
      ? db
          .prepare(
            `UPDATE project_settings
                SET settings = ?, version = version + 1,
                    updated_at = CURRENT_TIMESTAMP, updated_by = ?
              WHERE project_id = ? AND version = ? AND settings = ?
              RETURNING version, ${SETTINGS_WRITE_MARK}`,
          )
          .bind(nextJson, input.updatedBy, input.projectId, version, row.settings, mark)
      : db
          .prepare(
            `INSERT INTO project_settings (project_id, settings, version, updated_by)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (project_id) DO NOTHING
             RETURNING version, ${SETTINGS_WRITE_MARK}`,
          )
          .bind(input.projectId, nextJson, newVersion, input.updatedBy, mark)
    const [written] = await db.batch([
      head,
      ...ttsRowStmts(db, input.projectId, changes, SETTINGS_WRITE_GUARD, [mark]),
    ])
    if (changedRows(written)) return { status: 'ok', version: newVersion }
  }
  return { status: 'conflict' }
}

/**
 * A project's rows, read on their own, for a caller that already holds the
 * stored document. `available` is false when the voice tables are not there
 * yet (a worker deployed before migration 0226): the document is then the
 * whole answer and a write must leave `ttsSettings` in it.
 */
export async function readTtsRows(
  db: AquillaDb,
  projectId: string,
): Promise<{ rows: TtsRows | null; available: boolean }> {
  try {
    const row = await db
      .prepare(`SELECT ${TTS_ROWS_SELECT} FROM (SELECT ?::text AS project_id) ps`)
      .bind(projectId)
      .first<{ tts_voices: unknown; tts_entries: unknown }>()
    return { rows: rowsToTts(row?.tts_voices, row?.tts_entries), available: true }
  } catch (err) {
    if (!isUndefinedTableError(err)) throw err
    return { rows: null, available: false }
  }
}

/**
 * The stored settings document with `ttsSettings` as the project reads it:
 * for a reader with its own `SELECT settings` that hands the value to
 * something that goes on to edit the voices or the cast (rule 6 of 0019).
 * Every other key is the document's own.
 */
export async function withTtsRows(
  db: AquillaDb,
  projectId: string,
  settings: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { rows } = await readTtsRows(db, projectId)
  if (!rows) return settings
  return { ...settings, [TTS_SETTINGS_KEY]: mergeTtsSettings(settings[TTS_SETTINGS_KEY], rows) }
}

export type StoreSettingsDocumentResult =
  | { status: 'ok'; bytes: number }
  /** The settings changed under every attempt. Nothing was written. */
  | { status: 'conflict' }

/**
 * Store a settings document as it is given, for a writer that does not go
 * through `updateProjectSettingsShared`: the migration route, which reads a
 * project's settings, merges the cast it migrated, and posts the result. No
 * version is asked of the caller; the last writer wins, as it always has
 * there.
 *
 * `ttsSettings` in it is split exactly as a settings save splits it: the
 * voices and the per-line entries go to rows (only the ones that differ from
 * what is stored), and the document keeps the rest. Stored as given it would
 * leave a second copy of the cast in the document, beside the rows, and the
 * rows would win every later read.
 */
export async function storeSettingsDocument(
  db: AquillaDb,
  input: { projectId: string; settings: Record<string, unknown> },
): Promise<StoreSettingsDocumentResult> {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
    const row = await readStoredRow(db, input.projectId)
    const { rows, available } = await readTtsRows(db, input.projectId)
    const storedTts = (row?.settings ? parseDocument(row.settings) : null)?.[TTS_SETTINGS_KEY]
    const plan: TtsSavePlan = available
      ? planTtsSave(mergeTtsSettings(storedTts, rows), input.settings[TTS_SETTINGS_KEY], ttsDocumentHoldsRows(storedTts))
      : { kind: 'untouched' }
    const nextJson = JSON.stringify(
      plan.kind === 'rows' ? { ...input.settings, [TTS_SETTINGS_KEY]: plan.document } : input.settings,
    )
    const version = Number(row?.version ?? 0)
    const newVersion = version + 1
    const mark = newSettingsWriteMark()
    // The row read above, the rows read after it, and this write are three
    // statements. Anything that changed in between moved the version or the
    // text, so the swap fails and everything is read again.
    const head = row
      ? db
          .prepare(
            `UPDATE project_settings
                SET settings = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
              WHERE project_id = ? AND version = ? AND settings = ?
              RETURNING version, ${SETTINGS_WRITE_MARK}`,
          )
          .bind(nextJson, input.projectId, version, row.settings, mark)
      : db
          .prepare(
            `INSERT INTO project_settings (project_id, settings, version, updated_at)
             VALUES (?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT (project_id) DO NOTHING
             RETURNING version, ${SETTINGS_WRITE_MARK}`,
          )
          .bind(input.projectId, nextJson, newVersion, mark)
    const [written] = await db.batch([
      head,
      ...(plan.kind === 'rows'
        ? ttsRowStmts(db, input.projectId, plan.changes, SETTINGS_WRITE_GUARD, [mark])
        : []),
    ])
    if (changedRows(written)) return { status: 'ok', bytes: nextJson.length }
  }
  return { status: 'conflict' }
}
