// Shared project row-write logic for the Agent API v1.1 (spec
// 2026-07-17-agent-api-v1.1-design.md §2 "Shared module"). Lives in db/shared/
// so both auth-worker (its internal REST routes) and sync-worker (the
// receipt-only `CreateProject` / `UpdateProjectSettings` external commands)
// apply the SAME row writes with no forked logic.
//
// Scope of this module is deliberately narrow: it owns the DB writes only.
//   - Identity + authorization (org-role checks, project-role resolution) stay
//     in the caller — auth-worker resolves them via its Env-bound services
//     (getEffectiveOrgRole, getOrCreateUserOrg, resolveProjectRole); the
//     external command layer resolves them via db/shared/project-roles.ts.
//   - The best-effort sync-worker settings-change notification is transport,
//     not domain logic, and stays in the auth-worker route.
//
// Takes the bare `AquillaDb` handle (db/shim/postgres.ts) so it is callable from
// either worker — the same handle both inject as `env.AQUILLA_PG`.

import type { AquillaDb, AquillaStatement } from "../shim/postgres"
import { markProjectSyncLinksDirty, syncMetricSettingsChanged } from "./progress-sync-dirty"
import { isPrimaryRegistryLane } from "../../src/lib/lanes/registry-lanes"
import {
  askedLanesFromSpecs,
  ensureProjectLaneStmts,
  listProjectLanes,
  retryingLaneIdCollision,
  type AskedLane,
  type ExternalLaneSpec,
  type ProjectLaneRecord,
} from "./lanes"
import { clampThreshold, effectiveThreshold, loadOrgValidationDefaults } from "./validation-threshold"
import {
  LIVING_MEMORY_KEY,
  LIVING_MEMORY_SELECT,
  livingMemoryRowsExist,
  livingMemoryWriteStmts,
  mergeLivingMemoryEntries,
  planLivingMemoryWrite,
  rowsToLivingMemoryEntries,
} from "./living-memory-entries"
import { TTS_SETTINGS_KEY } from "./tts-ops"
import {
  isUndefinedTableError,
  mergeTtsSettings,
  planTtsSave,
  rowsToTts,
  TTS_ROWS_SELECT,
  ttsDocumentHoldsRows,
  ttsRowStmts,
} from "./tts-settings-rows"

// ──────────────────────────────────────────────────────────────────────────
// Create project
// ──────────────────────────────────────────────────────────────────────────

export interface CreateProjectInput {
  /** Client-chosen project id (also the R2 / event-log partition key). */
  projectId: string
  name: string
  /** Resolved org id, or null for an org-less (personal) project. */
  orgId: number | null
  /** Creator's user id (numeric, or its string form). */
  createdBy: number | string
  /**
   * AQU-1594: the language pair becomes lane rows in the same batch as the
   * project. It is NOT written into `project_settings` — new projects have no
   * project-level language keys. Omit both and the project still gets its
   * source lane (every project has one) and no target lane.
   *
   * The first target lane's `legacy_tag` is the language string, not `''`.
   */
  settingsSeed?: { sourceLanguage?: string; targetLanguage?: string }
  /**
   * Target lanes beyond the single `settingsSeed.targetLanguage`, each with
   * the language the user typed and an optional display name. Same batch.
   */
  targetLanes?: ReadonlyArray<{ language: string; name?: string | null }>
  /**
   * AQU-1615: explicit lanes from the external API (role, language, optional
   * name, optional code). When set, these are the lanes — `settingsSeed` and
   * `targetLanes` are not also applied, and no project-level language key is
   * written. The app create path leaves this unset.
   */
  lanes?: readonly ExternalLaneSpec[]
}

/**
 * Insert a project row and, only when THIS call inserted it, the creator's
 * Owner grant (AQU-2357) and the project's lanes. `created_by` is history only.
 * Returns whether the project row was newly inserted (false on an id collision
 * — the caller decides whether that is a conflict or a benign retry).
 *
 * The project id is client-chosen and not secret, so on a collision nothing at
 * all is written: an Owner grant or lane written into an existing project would
 * hand that project to whoever guessed its id. A genuine retry by the creator
 * needs nothing written either — the first attempt's grant and lanes committed
 * with its project row, or none of them did and this call inserts afresh. The
 * guard is "inserted by this call", not "created_by = caller": a creator an
 * Owner later demoted must not get Owner back by re-posting the create.
 *
 * Throws on any DB error; the caller owns the error → HTTP-status mapping (the
 * auth-worker route wraps this in try/catch and returns 500 unchanged).
 *
 * AQU-1594: the same transaction writes the source lane and each requested
 * target lane. No project-level language keys are written.
 */
export async function createProjectShared(
  db: AquillaDb,
  input: CreateProjectInput,
): Promise<{ inserted: boolean }> {
  const transaction = db.transaction?.bind(db)
  if (!transaction) throw new Error("createProjectShared needs a database handle with transactions")
  // Lane ids are minted inside the attempt. A uq_lanes_id collision rolls the
  // whole transaction back, so repeating it does not insert the project twice.
  return retryingLaneIdCollision(() =>
    transaction(async (tx) => {
      const created = await tx
        .prepare(
          `INSERT INTO projects (id, name, org_id, created_by)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO NOTHING
           RETURNING id`,
        )
        .bind(input.projectId, input.name, input.orgId, input.createdBy)
        .first<{ id: string }>()
      if (!created) return { inserted: false }

      const stmts: AquillaStatement[] = [
        tx
          .prepare(
            `INSERT INTO project_members (project_id, user_id, role_level, granted_by)
             VALUES (?, ?, 700, ?)
             ON CONFLICT(project_id, user_id) DO UPDATE
               SET role_level = 700
               WHERE project_members.role_level < 700`,
          )
          .bind(input.projectId, input.createdBy, input.createdBy),
        ...ensureProjectLaneStmts(tx, input.projectId, { lanes: lanesForNewProject(input) }),
      ]
      // Sequential: a batch inside db.transaction() cannot open its own.
      for (const stmt of stmts) await stmt.run()
      return { inserted: true }
    }),
  )
}

/** Source lane plus each requested target. The first target's tag is its language. */
function lanesForNewProject(input: CreateProjectInput): AskedLane[] {
  if (input.lanes) {
    const asked = askedLanesFromSpecs(input.lanes)
    if (!asked.ok) throw new Error(asked.message)
    // A project always has a source lane. An explicit list that names only
    // targets still gets one, with no language, the same as an empty seed.
    if (!asked.lanes.some((lane) => lane.role === "source")) {
      return [{ role: "source", language: "" }, ...asked.lanes]
    }
    return asked.lanes
  }
  const source = typeof input.settingsSeed?.sourceLanguage === "string"
    ? input.settingsSeed.sourceLanguage.trim()
    : ""
  const lanes: AskedLane[] = [{ role: "source", language: source }]
  const addTarget = (language: string, name?: string | null) => {
    const trimmed = language.trim()
    if (!trimmed) return
    if (lanes.some((lane) => lane.role === "target" && isPrimaryRegistryLane(trimmed, lane.language))) return
    lanes.push({
      role: "target",
      language: trimmed,
      name: name?.trim() ? name.trim() : null,
      legacyTag: trimmed,
    })
  }
  if (typeof input.settingsSeed?.targetLanguage === "string") {
    addTarget(input.settingsSeed.targetLanguage)
  }
  for (const target of input.targetLanes ?? []) addTarget(target.language, target.name)
  return lanes
}

// ──────────────────────────────────────────────────────────────────────────
// Project settings — versioned JSON blob with optimistic-concurrency control
// (ported verbatim from auth-worker/src/routes/project-settings.ts so the two
// callers share one implementation).
// ──────────────────────────────────────────────────────────────────────────

interface ProjectSettingsRow {
  project_id: string
  settings: string
  version: number
  updated_at: string | null
  updated_by: number | null
  /** AQU-2719: the `LIVING_MEMORY_SELECT` aggregate. Absent (not null) on any
   *  caller that does not select it, which reads as "fall back to the blob". */
  living_memory_entries?: unknown
  /** AQU-2940: the two `TTS_ROWS_SELECT` aggregates. Absent on a caller that
   *  does not select them, which reads as "the document is the whole value". */
  tts_voices?: unknown
  tts_entries?: unknown
}

/**
 * What the write path needs beyond the response a reader gets (AQU-2940).
 */
export interface ProjectSettingsState extends ProjectSettingsResponse {
  /**
   * `ttsSettings` as the document holds it, before the rows are merged in. A
   * save reads it to tell a project that has moved to rows (the document
   * keeps only the skeleton) from one that has not (this save is its move).
   */
  storedTts: unknown
  /**
   * False when the voice tables are not there: a worker deployed before 0226
   * was applied. A save then stores `ttsSettings` in the document as it
   * always did, and the per-item route answers that it is not available.
   */
  ttsRowsAvailable: boolean
}

export interface ProjectSettingsResponse {
  projectId: string
  settings: Record<string, unknown>
  version: number
  updatedAt: string | null
  updatedBy: number | null
  /** Lane rows for this project. Absent on older writers that only return the settings blob. */
  lanes?: ProjectLaneRecord[]
}

export function normalizeSettings(
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...settings }
  if (next.decaySettings == null && next.healthSettings != null) {
    next.decaySettings = next.healthSettings
  }
  // Backward-compatible read alias while the workspace health UI still uses
  // healthSettings. New writers should prefer decaySettings.
  if (next.healthSettings == null && next.decaySettings != null) {
    next.healthSettings = next.decaySettings
  }
  // Validation histograms are intentionally capped at 15+. Persist the same
  // bounded value every reader uses so old/hand-written settings cannot make
  // the file rollup disagree with the detailed progress endpoint.
  if (next.validationCount != null) {
    next.validationCount = validationThreshold(next)
  }
  // AQU-490: the audio threshold gets the same treatment, and needs it more.
  // It has been a writable settings key since AQU-508 with nothing clamping
  // it, so a hand-written or old client value reaches the blob verbatim — and
  // the histogram it is compared against only has buckets up to 15, so an
  // unclamped 999 would make every recording permanently unvalidated with no
  // way to see why.
  if (next.validationCountAudio != null) {
    next.validationCountAudio = clampThreshold(next.validationCountAudio)
  }
  return next
}

function validationThreshold(settings: Record<string, unknown>): number {
  return clampThreshold(settings.validationCount)
}

/**
 * "The settings row written earlier in this batch is still the stored one."
 * Binds (projectId, newVersion, newSettingsJson). Every statement batched
 * alongside a settings write carries it, so a write that lost its version
 * race changes nothing but the row it failed to update. AQU-2719 gave it a
 * name so the projection statements and the living-memory rows cannot drift
 * into two different guards.
 */
const SETTINGS_ROW_GUARD = `EXISTS (
    SELECT 1 FROM project_settings
     WHERE project_id = ? AND version = ? AND settings = ?
  )`

/**
 * The settings object to STORE, with the living-memory key set to what the
 * plan says the blob should keep (or removed when the rows carry it all).
 * Never mutates the caller's object: `normalizedSettings` stays the value the
 * response and the inherit cascade see.
 */
function applyLivingMemoryBlobValue(
  settings: Record<string, unknown>,
  blobValue: unknown[] | undefined,
): Record<string, unknown> {
  const next = { ...settings }
  if (blobValue === undefined) delete next[LIVING_MEMORY_KEY]
  else next[LIVING_MEMORY_KEY] = blobValue
  return next
}

function validationProjectionStmts(
  db: AquillaDb,
  projectId: string,
  threshold: number,
  newVersion: number,
  newSettingsJson: string,
) {
  // Both statements are guarded by the settings row written earlier in the
  // same batch. If the optimistic UPDATE matched zero rows, these are no-ops;
  // the caller then returns 409 without any projection changes.
  const guard = SETTINGS_ROW_GUARD
  return [
    db.prepare(
      // AQU-538: validations are per target-language lane, so each target
      // row's validated flag counts only its own lane's validators
      // (v.target_lang = c.target_lang). N=1 (all rows '') is byte-identical.
      `UPDATE cells c
          SET validated = CASE WHEN (
            SELECT COUNT(*) FROM cell_validators v
             WHERE v.project_id = c.project_id
               AND v.file_id = c.file_id
               AND v.cell_id = c.cell_id
               AND v.lane_id = c.lane_id
               AND v.event_id = c.event_id
          ) >= ? THEN 1 ELSE 0 END
        WHERE c.project_id = ? AND c.side = 'target' AND ${guard}`,
    ).bind(threshold, projectId, projectId, newVersion, newSettingsJson),
    db.prepare(
      `UPDATE files f
          SET approved_count = (
            SELECT COUNT(*) FROM cells c
             WHERE c.project_id = f.project_id
               AND c.file_id = f.id
               AND c.side = 'target'
               AND c.validated = 1
          )
        WHERE f.project_id = ? AND ${guard}`,
    ).bind(projectId, projectId, newVersion, newSettingsJson),
  ]
}

function rowToResponse(
  row: ProjectSettingsRow,
): ProjectSettingsResponse & { storedTts: unknown } {
  let settings: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(row.settings)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      settings = parsed as Record<string, unknown>
    }
  } catch {
    // Stored value is non-JSON — treat as empty rather than 500ing the
    // read path. Clients can overwrite via PUT to repair.
    settings = {}
  }
  // AQU-2719: livingMemoryEntries lives in `project_living_memory_entries`,
  // not in the blob. Put it back so every reader sees the key it always saw —
  // the rows first, then anything still in the blob that they do not carry.
  // A caller that did not select the aggregate (and every test double) gets
  // `undefined` here and falls back to the blob, which is the required
  // behaviour for an un-migrated project rather than a special case.
  const merged = mergeLivingMemoryEntries(
    rowsToLivingMemoryEntries(row.living_memory_entries),
    settings[LIVING_MEMORY_KEY],
  )
  if (merged === undefined) {
    delete settings[LIVING_MEMORY_KEY]
  } else {
    settings = { ...settings, [LIVING_MEMORY_KEY]: merged }
  }
  // AQU-2940: the voice library and the per-line maps of `ttsSettings` live
  // in `project_tts_voices` / `project_tts_entries`. Put them back the same
  // way: the rows first, then whatever the document still holds that they do
  // not carry. With no rows `mergeTtsSettings` returns the stored value
  // itself, so a project that has not moved reads exactly what is stored.
  const storedTts = settings[TTS_SETTINGS_KEY]
  const mergedTts = mergeTtsSettings(storedTts, rowsToTts(row.tts_voices, row.tts_entries))
  if (mergedTts !== storedTts) settings = { ...settings, [TTS_SETTINGS_KEY]: mergedTts }
  return {
    projectId: row.project_id,
    settings: normalizeSettings(settings),
    version: row.version,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    storedTts,
  }
}

const SETTINGS_COLUMNS = `ps.project_id, ps.settings, ps.version, ps.updated_at, ps.updated_by`

/**
 * The settings row, with the collections that moved to rows alongside it: the
 * living-memory entries (AQU-2719) and the voices and per-line voice data
 * (AQU-2940).
 *
 * Each rides along as a correlated subquery, so a project whose collections
 * moved costs no extra round-trip — this runs on the write path too, which
 * loads settings up to three times per save.
 *
 * It falls back, one step at a time, when a table is not there. No reader may
 * assume the rows exist, and that has to hold in SQL too: the worker may be
 * deployed before a migration is applied (either order is allowed), and
 * several test harnesses build only the tables they need. The fallback is NOT
 * memoized and catches only "undefined table" — a transient error that got
 * remembered as "no table" would silently read a migrated project's rows as
 * absent, which is the one failure worse than an error.
 */
async function loadSettingsRow(
  db: AquillaDb,
  projectId: string,
): Promise<{ row: ProjectSettingsRow | null; ttsRowsAvailable: boolean }> {
  const read = (columns: string) =>
    db
      .prepare(
        `SELECT ${columns}
           FROM project_settings ps
          WHERE ps.project_id = ?`,
      )
      .bind(projectId)
      .first<ProjectSettingsRow>()
  // Most to least: both collections, then each alone, then the document only.
  // "Each alone" matters for the voices: a database that has the voice tables
  // must never be written as if it had none, whatever else it is missing.
  const attempts: { columns: string; tts: boolean; warn?: string }[] = [
    { columns: `${SETTINGS_COLUMNS}, ${LIVING_MEMORY_SELECT}, ${TTS_ROWS_SELECT}`, tts: true },
    {
      columns: `${SETTINGS_COLUMNS}, ${LIVING_MEMORY_SELECT}`,
      tts: false,
      warn: "[tts-settings] voice tables absent; reading ttsSettings from the document alone",
    },
    {
      columns: `${SETTINGS_COLUMNS}, ${TTS_ROWS_SELECT}`,
      tts: true,
      warn: "[living-memory] entries table absent; reading living memory from the blob alone",
    },
  ]
  for (const attempt of attempts) {
    try {
      const row = await read(attempt.columns)
      if (attempt.warn) console.warn(attempt.warn)
      return { row, ttsRowsAvailable: attempt.tts }
    } catch (err) {
      if (!isUndefinedTableError(err)) throw err
    }
  }
  console.warn("[project-settings] collection tables absent; reading settings from the document alone")
  return { row: await read(SETTINGS_COLUMNS), ttsRowsAvailable: false }
}

/**
 * Read the current settings for a project. Returns empty defaults at version 0
 * when no row exists yet — the row is created lazily by the first write.
 */
export async function loadProjectSettings(
  db: AquillaDb,
  projectId: string,
): Promise<ProjectSettingsResponse> {
  const { storedTts, ttsRowsAvailable, ...response } = await loadProjectSettingsState(db, projectId)
  void storedTts
  void ttsRowsAvailable
  return response
}

/**
 * `loadProjectSettings`, plus what a writer of `ttsSettings` has to know
 * about how it is stored (AQU-2940). Readers want `loadProjectSettings`.
 */
export async function loadProjectSettingsState(
  db: AquillaDb,
  projectId: string,
): Promise<ProjectSettingsState> {
  const { row, ttsRowsAvailable } = await loadSettingsRow(db, projectId)

  if (row) {
    const response = rowToResponse(row)
    response.lanes = await listProjectLanes(db, projectId)
    return { ...response, ttsRowsAvailable }
  }

  // No row yet — treat as empty defaults at version 0. We don't auto-create
  // the row on read; first write does the upsert.
  return {
    projectId,
    settings: {},
    version: 0,
    updatedAt: null,
    updatedBy: null,
    lanes: await listProjectLanes(db, projectId),
    storedTts: undefined,
    ttsRowsAvailable,
  }
}

export interface UpdateProjectSettingsInput {
  projectId: string
  settings: Record<string, unknown>
  /** Optimistic-concurrency guard — must equal the currently-stored version. */
  ifMatchVersion: number
  /**
   * Writer's user id (numeric, or its string form). OPS-59: `null` is
   * accepted and stored — `project_settings.updated_by` is a nullable BIGINT,
   * so a propagation with no resolvable writer records no attribution rather
   * than failing the whole write with a bigint parse error.
   */
  updatedBy: number | string | null
  /**
   * AQU-1075: this write is the link copying a field into a downstream.
   * Skip the inherit prepare (it would detach the field being copied) and
   * skip a further cascade from this write — the caller walks the chain.
   */
  inheritPropagation?: boolean
  /** Originals for knowledge documents copied with a newly enabled field. */
  blobs?: {
    get(key: string): Promise<{
      arrayBuffer(): Promise<ArrayBuffer>
      httpMetadata?: { contentType?: string }
    } | null>
    put(
      key: string,
      value: ArrayBuffer | Uint8Array,
      options?: { httpMetadata?: { contentType?: string } },
    ): Promise<unknown>
    delete(key: string): Promise<unknown>
  } | null
  r2KeyPrefix?: string
}

/**
 * Outcome of a settings write, discriminated so the caller maps each case to
 * its own HTTP status while this module stays transport-agnostic:
 *   - `ok`       → the write landed; `settings` is the freshly-stored row.
 *   - `conflict` → version drift (pre-check or a racing writer); `current` is
 *                  the now-stored row for the client to rebase on.
 *   - `error`    → the INSERT or version-guarded UPDATE failed for a non-conflict
 *                  reason; `message` is the DB error text.
 *
 * Both write paths disambiguate a losing race (→ `conflict`) from a real DB
 * failure (→ `error`); neither throws an uncaught exception. The caller maps
 * `error` to its own 500, matching the internal route's original behavior.
 */
export type UpdateProjectSettingsResult =
  | {
      status: "ok"
      settings: ProjectSettingsResponse
      /** Live downstreams this save copied into, with the version now stored. */
      propagated?: { projectId: string; version: number }[]
    }
  | { status: "conflict"; current: ProjectSettingsResponse }
  | { status: "error"; message: string }

export interface PatchProjectSettingsInput {
  projectId: string
  /** Top-level settings keys to replace; each op's value replaces that key
   *  wholesale (no deep merge). JSON cannot express undefined, so ops cannot
   *  delete a key — write null instead. */
  ops: { key: string; value: unknown }[]
  /** Optimistic-concurrency guard — must equal the currently-stored version. */
  ifMatchVersion: number
  /**
   * Writer's user id (numeric, or its string form). OPS-59: `null` is
   * accepted and stored — `project_settings.updated_by` is a nullable BIGINT,
   * so a propagation with no resolvable writer records no attribution rather
   * than failing the whole write with a bigint parse error.
   */
  updatedBy: number | string | null
}

/**
 * Field-scoped variant of updateProjectSettingsShared (AQU-926 PatchSettings):
 * load the live blob, replace only the named top-level keys, and delegate the
 * versioned write to updateProjectSettingsShared — so normalization, the
 * version guard, and the validation-threshold re-projection are shared, not
 * forked. Race-safe by composition: a writer landing between our load and the
 * delegated write moves the version, and the delegate's own `ifMatchVersion`
 * pre-check / guarded UPDATE returns `conflict`.
 */
export async function patchProjectSettingsShared(
  db: AquillaDb,
  input: PatchProjectSettingsInput,
): Promise<UpdateProjectSettingsResult> {
  const current = await loadProjectSettings(db, input.projectId)
  if (input.ifMatchVersion !== current.version) {
    return { status: "conflict", current }
  }
  const merged: Record<string, unknown> = { ...current.settings }
  for (const op of input.ops) merged[op.key] = op.value
  return updateProjectSettingsShared(db, {
    projectId: input.projectId,
    settings: merged,
    ifMatchVersion: input.ifMatchVersion,
    updatedBy: input.updatedBy,
  })
}

/**
 * Apply a version-guarded settings write. Encapsulates: version pre-check,
 * normalization, first-write INSERT vs `version = version + 1` UPDATE,
 * validation-threshold change detection, and the projection fan-out that
 * re-derives `cells.validated` / `files.approved_count` when the threshold
 * moves. The projection statements are batched atomically with the settings
 * write and self-guard on the written row, so a lost UPDATE race leaves the
 * projection untouched.
 */
export async function updateProjectSettingsShared(
  db: AquillaDb,
  input: UpdateProjectSettingsInput,
): Promise<UpdateProjectSettingsResult> {
  // `current` is the plain response: it is handed back on a conflict, and the
  // stored `ttsSettings` beside it has not been through the lane read wall.
  const { storedTts, ttsRowsAvailable, ...current } = await loadProjectSettingsState(db, input.projectId)

  if (input.ifMatchVersion !== current.version) {
    return { status: "conflict", current }
  }

  // AQU-1075: a normal save keeps the link's choice, detaches a field the
  // maintainer just edited, and pulls a field they just turned on. A copy
  // the link itself is writing skips this — otherwise the copy would detach
  // the field it is delivering. A failure here must not refuse the save.
  let settingsToStore = input.settings
  let pullKnowledge = false
  if (!input.inheritPropagation) {
    try {
      const inherited = await import("./inherited-settings")
      const prepared = await inherited.prepareInheritedSettingsWrite(
        db,
        input.projectId,
        current.settings,
        input.settings,
      )
      settingsToStore = prepared.settings
      pullKnowledge = prepared.pullKnowledge
    } catch (err) {
      console.error("[inherited-settings] prepare failed:", err)
    }
  }

  const normalizedSettings = normalizeSettings(settingsToStore)
  // AQU-2719: livingMemoryEntries is stored as rows. This is also the move
  // itself for a project that has not been backfilled yet — its next save
  // carries the key out of the blob. `storedSettings` is what the blob gets;
  // `normalizedSettings` stays the value callers and the inherit cascade see,
  // so nothing downstream can tell the storage moved.
  const livingMemory = planLivingMemoryWrite(
    current.settings[LIVING_MEMORY_KEY],
    normalizedSettings[LIVING_MEMORY_KEY],
  )
  let storedSettings = livingMemory.kind === "untouched"
    ? normalizedSettings
    : applyLivingMemoryBlobValue(normalizedSettings, livingMemory.blobValue)
  // AQU-2940: the voices and the per-line maps of `ttsSettings` are stored as
  // rows, and the document keeps the rest. This is also the move for a
  // project whose document still holds them. A client echoes the whole value
  // on every save of any setting, so the plan writes only the rows that
  // differ from what was loaded: an unchanged echo writes none. With the
  // voice tables absent the value is stored in the document as it always was.
  const ttsPlan = ttsRowsAvailable
    ? planTtsSave(
        current.settings[TTS_SETTINGS_KEY],
        normalizedSettings[TTS_SETTINGS_KEY],
        ttsDocumentHoldsRows(storedTts),
      )
    : ({ kind: "untouched" } as const)
  if (ttsPlan.kind === "rows") {
    storedSettings = { ...storedSettings, [TTS_SETTINGS_KEY]: ttsPlan.document }
  }
  // Whether the ROWS need rewriting is a separate question from what the blob
  // stores. The SPA's save echoes every key it did not touch, so an edit to
  // some other setting arrives carrying the same entries — and rewriting them
  // would be one round-trip per entry (`batch()` runs sequentially) for no
  // change. An unchanged collection only needs writing when the project has
  // not moved yet, and this save is its move.
  const livingMemoryChanged = JSON.stringify(current.settings[LIVING_MEMORY_KEY] ?? null)
    !== JSON.stringify(normalizedSettings[LIVING_MEMORY_KEY] ?? null)
  const rewriteLivingMemoryRows = livingMemory.kind === "project"
    && (livingMemoryChanged || !(await livingMemoryRowsExist(db, input.projectId)))
  const newSettingsJson = JSON.stringify(storedSettings)
  const newVersion = current.version + 1
  // AQU-1771: compare EFFECTIVE thresholds. A project that clears its own
  // value falls back to the org's default, which re-projects `cells.validated`
  // exactly as typing that number in would.
  const orgDefaults = await loadOrgValidationDefaults(db, input.projectId)
  const oldThreshold = effectiveThreshold(current.settings.validationCount, orgDefaults.validationCount)
  const newThreshold = effectiveThreshold(normalizedSettings.validationCount, orgDefaults.validationCount)
  const thresholdChanged = oldThreshold !== newThreshold
  // AQU-2719: the entry rows ride in the SAME batch as the settings row and
  // carry the same "the row I wrote is still stored" guard, so a lost version
  // race leaves them untouched — the rows can never describe a blob that was
  // never stored.
  const livingMemoryStmts = !rewriteLivingMemoryRows || livingMemory.kind !== "project"
    ? []
    : livingMemoryWriteStmts(
        db,
        input.projectId,
        livingMemory.entries,
        SETTINGS_ROW_GUARD,
        [input.projectId, newVersion, newSettingsJson],
      )
  // AQU-2940: and so do the voice rows, for the same reason.
  const ttsStmts = ttsPlan.kind !== "rows"
    ? []
    : ttsRowStmts(
        db,
        input.projectId,
        ttsPlan.changes,
        SETTINGS_ROW_GUARD,
        [input.projectId, newVersion, newSettingsJson],
      )
  // AQU-2223: a settings write never creates a lane. Lanes are made by the
  // lane routes and by project create / import / migrate, from the languages
  // those callers are given — not from keys left in the blob.

  // No existing row yet — INSERT. Otherwise UPDATE with a version guard so a
  // racing writer can't sneak past us.
  if (current.updatedAt == null) {
    try {
      const stmts = [
        db.prepare(
          `INSERT INTO project_settings
             (project_id, settings, version, updated_by)
           VALUES (?, ?, ?, ?)`,
        ).bind(input.projectId, newSettingsJson, newVersion, input.updatedBy),
      ]
      if (thresholdChanged) {
        stmts.push(...validationProjectionStmts(
          db, input.projectId, newThreshold, newVersion, newSettingsJson,
        ))
      }
      stmts.push(...livingMemoryStmts)
      stmts.push(...ttsStmts)
      await db.batch(stmts)
    } catch (err) {
      // Race: another request inserted between our load and insert. Re-read and
      // return conflict only if another writer actually won. A projection /
      // database failure must remain an error, not masquerade as a conflict.
      const fresh = await loadProjectSettings(db, input.projectId)
      if (fresh.version !== current.version) {
        return { status: "conflict", current: fresh }
      }
      const message = err instanceof Error ? err.message : String(err)
      console.error("project_settings insert failed:", err)
      return { status: "error", message }
    }
  } else {
    const stmts = [
      db.prepare(
        `UPDATE project_settings
            SET settings   = ?,
                version    = version + 1,
                updated_at = CURRENT_TIMESTAMP,
                updated_by = ?
          WHERE project_id = ? AND version = ?
          RETURNING version`,
      ).bind(newSettingsJson, input.updatedBy, input.projectId, input.ifMatchVersion),
    ]
    if (thresholdChanged) {
      stmts.push(...validationProjectionStmts(
        db, input.projectId, newThreshold, newVersion, newSettingsJson,
      ))
    }
    stmts.push(...livingMemoryStmts)
    stmts.push(...ttsStmts)
    // H3: catch DB errors on the version-guarded UPDATE (e.g. a projection
    // statement failing) and return the discriminated `error` result rather than
    // letting the exception propagate uncaught. The caller (auth-worker route /
    // sync-worker commit) maps `error` to its own 500 — mapping unchanged, but a
    // thrown exception no longer escapes this module. A genuine losing race still
    // returns `conflict` (0-row guard below); only real failures are `error`.
    let result: Awaited<ReturnType<typeof db.batch>>[number]
    try {
      ;[result] = await db.batch(stmts)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error("project_settings update failed:", err)
      return { status: "error", message }
    }

    const changes = result.meta?.changes
    if ((typeof changes === "number" && changes === 0) || result.results.length === 0) {
      const fresh = await loadProjectSettings(db, input.projectId)
      return { status: "conflict", current: fresh }
    }
  }

  // AQU-1771: a linked Monday board must not keep the old percentages until
  // the next edit. Downstream copies the link writes come back through here
  // with their own before/after, so each marks itself.
  if (syncMetricSettingsChanged(current.settings, normalizedSettings)) {
    await markProjectSyncLinksDirty(db, [input.projectId])
  }

  const fresh = await loadProjectSettings(db, input.projectId)
  let propagated: { projectId: string; version: number }[] = []
  if (!input.inheritPropagation) {
    try {
      const inherited = await import("./inherited-settings")
      propagated = await inherited.afterInheritedSettingsWrite(db, {
        projectId: input.projectId,
        before: current.settings,
        after: normalizedSettings,
        updatedBy: input.updatedBy,
        pullKnowledge,
        blobs: input.blobs,
        r2KeyPrefix: input.r2KeyPrefix,
      })
    } catch (err) {
      console.error("[inherited-settings] propagate failed:", err)
    }
  }
  const settings = propagated.length > 0 || pullKnowledge
    ? await loadProjectSettings(db, input.projectId)
    : fresh
  return {
    status: "ok",
    settings,
    ...(propagated.length > 0 ? { propagated } : {}),
  }
}
