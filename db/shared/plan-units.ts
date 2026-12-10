// AQU-1092…1098: what a PLANNING UNIT is, as SQL both workers can run.
//
// Lives in db/shared/ (taking the bare AquillaDb handle) because two callers
// need the identical definition and must never drift: sync-worker serves the
// project's plan board, and auth-worker counts units per project for the org
// table's "N of M done". A forked definition would show a different total in
// two places on the same screen.
//
// THE RULE. A planning unit is the row a project manager plans by:
//   * normally the FILE — an episode, a document, a one-book file;
//   * but where a file subdivides into parts with STABLE CANONICAL IDENTITY,
//     each part instead. Today that means the Bible books inside a Scripture
//     file, and a file that has book rows contributes NO file-grain unit.
//
// Identity is the whole point of the restriction. A target date and a Done
// mark have to find their unit again next week, and a book code survives a
// re-import byte-for-byte where a heading string does not — so flat sections
// stay drill-down detail and never become plan rows.
//
// Enumeration reads file_section_progress rather than re-deriving books from
// canonical_ref: the projection already decided which files are Scripture and
// which books they hold, and asking twice invites the two answers to differ.

import { countedFileSql } from "./counted-files"
import type { AquillaDb, AquillaStatement } from "../shim/postgres"
import { laneIndependentProgressSql } from "./lane-sql"
import { fileDeliversSql } from "../../src/lib/lanes/lane-delivers"

/**
 * Which files can hold plan units.
 *
 * Tombstoned files are out. So are the hidden companion files — the cue sheet
 * the audio workflow records against, a linked video's caption track — which
 * never appear in a file list and are not something anyone plans. Every other
 * live file is a legitimate unit; `kind` is not a usable discriminator here
 * because it falls back through `role` and then to 'codex'.
 *
 * AQU-1626 moved the rule itself to db/shared/counted-files.ts, where every
 * other surface that measures work now reads it from. This alias stays because
 * the name reads better at the two call sites below, not because the plan board
 * has a definition of its own.
 */
export const PLAN_UNIT_FILE_PREDICATE = countedFileSql('f')

/**
 * One row per planning unit, as a subquery.
 *
 * `fileScope` is an extra predicate on alias `f` supplying the caller's own
 * binds (e.g. `f.project_id = ?`), so this composes into a bigger query
 * instead of forcing a temp table.
 *
 * The LATERAL yields either the file's distinct book keys or, when it has
 * none, a single '' row — which is exactly the "a file with books has no
 * file-grain unit" rule, expressed once.
 */
export function planUnitsSql(fileScope: string): string {
  return `SELECT f.project_id,
                 f.id          AS file_id,
                 f.name        AS file_name,
                 f.role        AS file_role,
                 f.kind        AS file_kind,
                 f.book_code   AS file_book_code,
                 f.meta        AS file_meta,
                 f.updated_at  AS file_updated_at,
                 f.cell_count  AS file_cell_count,
                 f.structural_cell_count AS file_structural_cell_count,
                 u.section_key
            FROM files f
            CROSS JOIN LATERAL (
              SELECT DISTINCT b.section_key
                FROM file_section_progress b
               WHERE b.project_id = f.project_id
                 AND b.file_id = f.id
                 AND b.scope = 'book'
              UNION ALL
              SELECT ''::text
               WHERE NOT EXISTS (
                 SELECT 1
                   FROM file_section_progress b2
                  WHERE b2.project_id = f.project_id
                    AND b2.file_id = f.id
                    AND b2.scope = 'book'
               )
            ) u
           WHERE ${PLAN_UNIT_FILE_PREDICATE}
             AND (${fileScope})`
}

/** A unit's progress for one lane, plus whatever the manager has planned. */
export interface PlanUnitRow {
  project_id: string
  file_id: string
  file_name: string
  file_role: string | null
  file_kind: string | null
  file_book_code: string | null
  /**
   * AQU-1278: the file's meta blob, for its sidebar folder (`corpusMarker`).
   * The board groups its in-order arrangement by the same folders the editor
   * shows, and the folder lives nowhere but here.
   */
  file_meta: string | null
  /** When the file row last changed — a folder rename moves this and nothing else. */
  file_updated_at: number | string | null
  section_key: string
  total_count: number
  filled_count: number
  validator_histogram: Record<string, number> | string
  // AQU-1083: the structural subset, so the board can subtract like every
  // other progress surface. Same lane fallback as the columns they shadow.
  structural_count: number
  structural_filled_count: number
  structural_validator_histogram: Record<string, number> | string
  audio_count: number
  audio_validated_count: number
  // AQU-1278: and the structural share of those two, so the board subtracts
  // recorded headings exactly as it subtracts the headings themselves.
  structural_audio_count: number
  structural_audio_validated_count: number
  // AQU-490: buckets of the per-cell minimum vote count across selected dub
  // takes, so the board applies the project's required validator count on read
  // instead of trusting a stored verdict that a threshold change invalidates.
  audio_validator_histogram: Record<string, number> | string
  structural_audio_validator_histogram: Record<string, number> | string
  /** Media redesign slice 2: the unit's own joint text × audio histogram (0187). */
  text_audio_validator_histogram?: Record<string, number> | string
  structural_text_audio_validator_histogram?: Record<string, number> | string
  /**
   * The denominator the audio counts are measured against: the CUE SHEET's
   * cell count where one is linked, and NULL where none is — which is the
   * signal "this unit's audio shares the text denominator", not "zero".
   */
  audio_total_count: number | null
  last_edit_at: number | null
  revision: number
  target_date: string | null
  done_at: number | null
  done_by: string | null
  progress_updated_at: number | string | null
  plan_updated_at: number | null
  plan_updated_by: string | null
}

/**
 * Units joined to their progress and plan rows.
 *
 * Binds, in order: projectId (units), lane, then whatever `extraScope` adds.
 *
 * LANE FALLBACK, and the asymmetry is deliberate. Totals and activity are
 * facts about the source text, so when the requested lane has no projection
 * row yet they fall back to the SOURCE lane's row (`pd`) — which is where
 * AQU-1599 put them. Audio counts fall back the same way, but a lane that
 * has a row reports its own. Filled and validated counts do NOT fall back: a
 * lane with no target rows is genuinely 0% translated, and borrowing another
 * lane's progress would claim work that does not exist. When no projection
 * row exists at all — a file imported before the projection, or mid-backfill
 * — total falls back to files.cell_count, the same last resort the progress
 * read uses.
 *
 * `pd` and `ps` used to be pinned to `target_lang = ''`. Two things broke that
 * pin: archiving the former default lane took the board's totals away with it,
 * and the source lane's own row carries '' in `target_lang` as well (its
 * `legacy_tag` is NULL), so the pin now matches two rows and would sum them.
 * Both are now laterals that take the source lane's row and, until AQU-1616's
 * batch recompute has given a file one, any lane's — see
 * laneIndependentProgressSql. `pl` resolves the lane ID the caller asked for,
 * so a request for the former default lane can no longer land on the source
 * lane's row.
 *
 * THE CUE SHEET (AQU-1278). A dubbing project does not record against its
 * subtitles. The importer writes a hidden `role: 'audio-cues'` sibling
 * anchored to the subtitle file, every take hangs off a CUE cell, and the two
 * files do not even share a cell count — 646 subtitle cells against 548 cues
 * on The Chosen's first episode. The cue file is correctly excluded from the
 * board (`PLAN_UNIT_FILE_PREDICATE`), so before this join the audio numbers
 * were read off the file that by construction has none, and every dubbed
 * episode on every real project read 0% recorded.
 *
 * So where a unit has a cue sheet, its audio pair comes from the SHEET's
 * projection row and `audio_total_count` carries the sheet's own denominator.
 * Sam's rule, 2026-09-16: measure the recording against the thing that was
 * recorded. No attempt is made to fold takes back through `cell_links` onto
 * the subtitle cells — the mapping is not 1:1 and nobody plans by it.
 *
 * Only file-grain units fold: a cue file anchors to a whole file, never to a
 * book inside one, and in local data every anchor is a `kind: 'vtt'` source.
 * Ids are UUIDv7, so `ORDER BY s.id DESC` is the newest-wins rule the editor
 * already uses for the same question (`ProjectWorkspace.tsx`, `audioCueSibling`).
 */
export function readPlanUnitsSql(extraScope = ""): string {
  // `extraScope` MUST land in a WHERE clause. Appended after the last LEFT
  // JOIN it would silently extend that join's ON condition instead — every
  // unit would still come back, and a caller reading the first row would get
  // the wrong one. The `TRUE` base keeps the composition safe when empty.
  //
  // AQU-1977: the requested lane is resolved ONCE, in want_lane, and both the
  // unit's own row (pl) and its cue sheet's row (psl) join on it — one bind,
  // in the place the single lane bind always sat.
  return `WITH units AS (${planUnitsSql("f.project_id = ?")}),
     want_lane AS (
       SELECT project_id, id AS lane_id, delivers FROM public.lanes
        WHERE role = 'target' AND legacy_tag = ?
          AND project_id IN (SELECT project_id FROM units)
     )
     SELECT u.project_id, u.file_id, u.file_name, u.file_role, u.file_kind,
            u.file_book_code, u.file_meta, u.file_updated_at, u.section_key,
            COALESCE(pl.total_count, pd.total_count,
                     CASE WHEN u.section_key = '' THEN u.file_cell_count END, 0) AS total_count,
            COALESCE(pl.filled_count, 0) AS filled_count,
            COALESCE(pl.validator_histogram, '{}'::jsonb) AS validator_histogram,
            COALESCE(pl.structural_count, pd.structural_count,
                     CASE WHEN u.section_key = '' THEN u.file_structural_cell_count END, 0) AS structural_count,
            COALESCE(pl.structural_filled_count, 0) AS structural_filled_count,
            COALESCE(pl.structural_validator_histogram, '{}'::jsonb) AS structural_validator_histogram,
            -- Each pair reads from the cue sheet's row the moment a sheet
            -- EXISTS, even before its projection row does: a sheet with no row
            -- yet has recorded nothing, and borrowing the anchor's numbers
            -- there would put the subtitle file's (always zero) takes back on
            -- the board wearing the cue sheet's denominator.
            CASE WHEN cs.id IS NOT NULL THEN COALESCE(psl.audio_count, ps.audio_count, 0)
                 ELSE COALESCE(pl.audio_count, pd.audio_count, 0) END AS audio_count,
            CASE WHEN cs.id IS NOT NULL THEN COALESCE(psl.audio_validated_count, ps.audio_validated_count, 0)
                 ELSE COALESCE(pl.audio_validated_count, pd.audio_validated_count, 0) END AS audio_validated_count,
            CASE WHEN cs.id IS NOT NULL THEN COALESCE(psl.structural_audio_count, ps.structural_audio_count, 0)
                 ELSE COALESCE(pl.structural_audio_count, pd.structural_audio_count, 0) END AS structural_audio_count,
            CASE WHEN cs.id IS NOT NULL THEN COALESCE(psl.structural_audio_validated_count, ps.structural_audio_validated_count, 0)
                 ELSE COALESCE(pl.structural_audio_validated_count, pd.structural_audio_validated_count, 0) END
              AS structural_audio_validated_count,
            -- Audio counts come from the requested lane's row (pl). A lane
            -- with no projection row yet falls back to the source-lane row
            -- (pd). A cue sheet reads the CUE FILE's rows: those takes live on
            -- the cue file, and reading pl there is the zero-audio bug AQU-1278
            -- fixed. AQU-1977: the cue file's row in the requested lane (psl),
            -- not its lane-independent one (ps) — since AQU-1591 a take belongs
            -- to a target lane and ps is the source lane's row, which never
            -- holds one, so every dubbed episode read 0 recorded in every
            -- language. ps stays the fallback, as pd is for pl.
            CASE WHEN cs.id IS NOT NULL THEN COALESCE(psl.audio_validator_histogram, ps.audio_validator_histogram, '{}'::jsonb)
                 ELSE COALESCE(pl.audio_validator_histogram, pd.audio_validator_histogram, '{}'::jsonb) END
              AS audio_validator_histogram,
            CASE WHEN cs.id IS NOT NULL THEN COALESCE(psl.structural_audio_validator_histogram, ps.structural_audio_validator_histogram, '{}'::jsonb)
                 ELSE COALESCE(pl.structural_audio_validator_histogram, pd.structural_audio_validator_histogram, '{}'::jsonb) END
              AS structural_audio_validator_histogram,
            -- Media redesign slice 2: the unit's OWN joint text × audio
            -- histogram — what a "Text and audio" language counts as done.
            -- Never the cue sheet's: its lines hold no text.
            COALESCE(pl.text_audio_validator_histogram, '{}'::jsonb) AS text_audio_validator_histogram,
            COALESCE(pl.structural_text_audio_validator_histogram, '{}'::jsonb)
              AS structural_text_audio_validator_histogram,
            -- NULL where there is no sheet: the reader's signal to measure
            -- audio against the text total, exactly as it always has.
            CASE WHEN cs.id IS NOT NULL
                 THEN COALESCE(ps.total_count, cs.cell_count, 0) END AS audio_total_count,
            -- Media redesign slice 1: recording and approving are activity. A
            -- take or a vote writes no cell row, so it never moves
            -- last_edit_at; for a language that counts its recordings, the
            -- unit's row (and its cue sheet's) restamp on every recompute and
            -- stand in. A Text language's clock is exactly what it was.
            -- Question 276: by what the FILE delivers, its own over the language's.
            CASE WHEN ${fileDeliversSql("u.file_meta", "(SELECT w.delivers FROM want_lane w WHERE w.project_id = u.project_id)")}
                        IN ('audio', 'text_and_audio')
                 THEN NULLIF(GREATEST(COALESCE(pl.last_edit_at, pd.last_edit_at, 0),
                                      COALESCE(pl.updated_at, 0), COALESCE(psl.updated_at, 0)), 0)
                 ELSE COALESCE(pl.last_edit_at, pd.last_edit_at) END AS last_edit_at,
            GREATEST(COALESCE(pl.revision, 0), COALESCE(pd.revision, 0),
                     COALESCE(ps.revision, 0), COALESCE(psl.revision, 0)) AS revision,
            -- The projection stamps this on every recompute. A backfill can
            -- fill in audio counts and activity WITHOUT advancing the event
            -- sequence, so the revision alone would leave the plan ETag
            -- byte-identical and a client caching an audio-less board forever.
            -- The cue sheet's stamp is in here for the same reason one step
            -- further out: a take recorded against a cue touches no row of the
            -- subtitle file, and without this the board that now reads its
            -- audio from the sheet would answer 304 to every request after it.
            GREATEST(COALESCE(pl.updated_at, 0), COALESCE(pd.updated_at, 0),
                     COALESCE(ps.updated_at, 0), COALESCE(psl.updated_at, 0),
                     -- The cue sheet's own row, so adding, removing or
                     -- restoring one moves the board ETag. See the cst join.
                     COALESCE(cst.touched_at, 0)) AS progress_updated_at,
            pu.target_date, pu.done_at, pu.done_by,
            pu.updated_at AS plan_updated_at, pu.updated_by AS plan_updated_by
       FROM units u
       LEFT JOIN LATERAL (
         ${laneIndependentProgressSql({
           projectCol: "u.project_id",
           fileCol: "u.file_id",
           scopeSql: "CASE WHEN u.section_key = '' THEN 'file' ELSE 'book' END",
           sectionKeySql: "u.section_key",
         })}
       ) pd ON TRUE
       LEFT JOIN file_section_progress pl
         ON pl.project_id = u.project_id AND pl.file_id = u.file_id
        AND pl.scope = CASE WHEN u.section_key = '' THEN 'file' ELSE 'book' END
        AND pl.section_key = u.section_key
        AND pl.lane_id = (SELECT w.lane_id FROM want_lane w WHERE w.project_id = u.project_id)
       LEFT JOIN LATERAL (
         SELECT s.id, s.cell_count
           FROM files s
          WHERE u.section_key = ''
            AND s.project_id = u.project_id
            AND s.anchor_file_id = u.file_id
            AND s.role = 'audio-cues'
            AND s.deleted_at IS NULL
          ORDER BY s.id DESC
          LIMIT 1
       ) cs ON TRUE
       /*
        * WHEN ANY CUE SIBLING WAS LAST TOUCHED — live or tombstoned.
        *
        * Whether a unit has a sheet is decided from the files table above, but
        * the clocks below fold only projection rows, and a cue file is
        * excluded from the unit set by PLAN_UNIT_FILE_PREDICATE, so its own
        * files.updated_at reached nothing. Deleting a sheet therefore flipped every audio
        * column on that unit — the quad falls back to the anchor's own zeroes
        * and audio_total_count goes NULL — while leaving the plan ETag
        * byte-identical, and the board went on serving cached numbers for a
        * sheet that no longer existed. A restore had the same hole in
        * reverse.
        *
        * Deliberately NOT filtered by deleted_at, and deliberately separate
        * from cs above: the moment a sheet is tombstoned it drops out of cs
        * entirely, taking its timestamp with it, which is exactly the event
        * that needs to move the clock. MAX over every sibling keeps it.
        */
       LEFT JOIN LATERAL (
         SELECT MAX(sc.updated_at) AS touched_at
           FROM files sc
          WHERE u.section_key = ''
            AND sc.project_id = u.project_id
            AND sc.anchor_file_id = u.file_id
            AND sc.role = 'audio-cues'
       ) cst ON TRUE
       LEFT JOIN LATERAL (
         ${laneIndependentProgressSql({
           projectCol: "u.project_id",
           fileCol: "cs.id",
           scopeSql: "'file'",
           sectionKeySql: "''",
         })}
       ) ps ON TRUE
       LEFT JOIN file_section_progress psl
         ON psl.project_id = u.project_id AND psl.file_id = cs.id
        AND psl.scope = 'file' AND psl.section_key = ''
        AND psl.lane_id = (SELECT w.lane_id FROM want_lane w WHERE w.project_id = u.project_id)
       LEFT JOIN plan_units pu
         ON pu.project_id = u.project_id AND pu.file_id = u.file_id
        AND pu.section_key = u.section_key
      WHERE TRUE ${extraScope}`
}

/** Does this (file, sectionKey) name a real unit of this project? */
export function planUnitExistsStmt(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  sectionKey: string,
): AquillaStatement {
  return db
    .prepare(
      `SELECT 1 AS ok
         FROM (${planUnitsSql("f.project_id = ? AND f.id = ?")}) u
        WHERE u.section_key = ?
        LIMIT 1`,
    )
    .bind(projectId, fileId, sectionKey)
}

export interface PlanUnitPatch {
  projectId: string
  fileId: string
  sectionKey: string
  /** undefined = leave alone; null = clear. */
  targetDate?: string | null
  /** undefined = leave alone. */
  done?: boolean
  author: string
  now: number
}

/**
 * Upsert one unit's plan.
 *
 * Each field is patched independently — setting a date must never disturb a
 * Done mark, and marking done must never disturb a date — so the two columns
 * are gated on whether the caller actually sent them.
 *
 * Marking a unit done twice keeps the FIRST mark's timestamp and author. The
 * provenance answers "who decided this was finished", and a second click by
 * someone else should not quietly reassign that.
 */
export function upsertPlanUnitStmt(db: AquillaDb, p: PlanUnitPatch): AquillaStatement {
  const patchTarget = p.targetDate !== undefined ? 1 : 0
  const patchDone = p.done !== undefined ? 1 : 0
  const doneAt = p.done ? p.now : null
  const doneBy = p.done ? p.author : null
  return db
    .prepare(
      `INSERT INTO plan_units (
         project_id, file_id, section_key, target_date, done_at, done_by, updated_at, updated_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (project_id, file_id, section_key) DO UPDATE SET
         target_date = CASE WHEN ? = 1 THEN excluded.target_date ELSE plan_units.target_date END,
         done_at = CASE
                     WHEN ? = 1 THEN CASE
                       WHEN excluded.done_at IS NULL THEN NULL
                       ELSE COALESCE(plan_units.done_at, excluded.done_at)
                     END
                     ELSE plan_units.done_at
                   END,
         done_by = CASE
                     WHEN ? = 1 THEN CASE
                       WHEN excluded.done_at IS NULL THEN NULL
                       ELSE COALESCE(plan_units.done_by, excluded.done_by)
                     END
                     ELSE plan_units.done_by
                   END,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
    )
    .bind(
      p.projectId, p.fileId, p.sectionKey,
      p.targetDate ?? null, doneAt, doneBy, p.now, p.author,
      patchTarget, patchDone, patchDone,
    )
}

/**
 * Per-project unit counts for the org table, as a CTE body.
 *
 * Binds, in order: the AoE cutoff date, then whatever `projectScope` adds.
 * Counting server-side keeps the portfolio payload scalar — shipping every
 * unit's (date, done) pair for hundreds of projects to compute one boolean
 * client-side would be a much larger response for no more information.
 */
export function planUnitCountsSql(projectScope: string): string {
  return `SELECT u.project_id,
                 COUNT(*) AS units_total,
                 COUNT(*) FILTER (WHERE pl.done_at IS NOT NULL) AS units_done,
                 COUNT(*) FILTER (
                   WHERE pl.done_at IS NULL
                     AND pl.target_date IS NOT NULL
                     AND pl.target_date < ?
                 ) AS units_overdue
            FROM (${planUnitsSql(projectScope)}) u
            LEFT JOIN plan_units pl
              ON pl.project_id = u.project_id
             AND pl.file_id = u.file_id
             AND pl.section_key = u.section_key
           GROUP BY u.project_id`
}

/**
 * Today's date in UTC-12, the last timezone on Earth to finish a day.
 *
 * A unit due on date D is late once D has ended everywhere, so `target_date <
 * aoeTodayIso(now)` is exactly the client's Anywhere-on-Earth rule expressed
 * as a string compare — which is why the count can be a SQL FILTER instead of
 * a per-row date computation.
 */
export function aoeTodayIso(now: number): string {
  return new Date(now - 12 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

export const TARGET_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * A well-formed AND real calendar date. The regex alone accepts 2026-13-45;
 * the round-trip rejects it, and rejects 2026-02-30 too.
 */
export function isValidTargetDate(value: string): boolean {
  if (!TARGET_DATE_RE.test(value)) return false
  const [y, m, d] = value.split("-").map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}
