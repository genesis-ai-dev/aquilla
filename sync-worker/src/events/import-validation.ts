// AQU-2997: an import of an existing translation validates what it brings in.
//
// A `target.cell.commit` an import writes may carry `validatedOnImport: true`.
// The projection then records ONE validation by the importer on that commit,
// in the same transaction as the commit itself. There is no `cell.validate`
// event and no second pass: a whole New Testament costs two extra set-based
// statements per batch, not one event and four statements per verse.
//
// The flag is a claim the perimeter settles before the event is stored:
// `importValidationRefusal` applies the project's validation role floor and
// named-validator list, and a refused flag is stripped from the payload
// (`withoutImportValidation`). A stored flag is therefore one that was
// allowed, which is why a rebuild can replay it without re-reading settings.
//
// "Allow self-validation" does NOT apply. That rule stops a translator from
// approving their own wording; imported text is somebody else's finished
// work, and the importer is vouching for it by bringing it in. Because the
// server cannot tell an import from a typed edit on POST /events, a client
// that may validate at all could send the flag on its own edit.

import type { AquillaDb, AquillaStatement } from '../../../db/shim/postgres'
import { effectiveThresholdSql } from '../../../db/shared/validation-threshold'
import type { PersistedEvent } from './event-projection'
import { ROLE } from './role-policy'
import { makeRequestCache } from './request-cache'
import type { WritePathSettings } from './write-path-settings'

/** The `target.cell.commit` payload key. */
export const VALIDATED_ON_IMPORT_KEY = 'validatedOnImport'

/** Rows per statement. Six binds a row, used twice, keeps this far below the bind limit. */
const IMPORT_VALIDATION_ROWS = 500

const FLOOR_LEVELS: Record<string, number> = {
  reviewer: ROLE.REVIEWER,
  project_lead: ROLE.PROJECT_LEAD,
  maintainer: ROLE.MAINTAINER,
}

/** True when a commit payload asks to be validated as it is imported. */
export function isValidatedOnImport(payload: unknown): boolean {
  return (
    payload !== null &&
    typeof payload === 'object' &&
    (payload as Record<string, unknown>)[VALIDATED_ON_IMPORT_KEY] === true
  )
}

/**
 * True when a commit payload carries the marks agent staging stamps on every
 * proposal (`ai_suggestion`, `agent_run_id`; auth-worker emit-stage.ts).
 *
 * [Pen test 2026-12-24] Such a commit may not claim the flag. A staged
 * proposal's payload is written by the model and applied verbatim by the
 * person who approves it, so a model (or text injected into what it read) could
 * add `validatedOnImport: true` and have AI text land already validated in the
 * approver's name. No `cell.validate` event exists for that vote, so nothing
 * marks it as an agent's, and a published "approved only" link would serve the
 * text as human-reviewed. Imported text is somebody's finished work; an AI
 * proposal is not, and approving a changeset is not validating its cells.
 */
export function isAiMarkedCommit(payload: unknown): boolean {
  if (payload === null || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  return p.ai_suggestion === true || (p.agent_run_id !== undefined && p.agent_run_id !== null)
}

/** The payload without the flag. Returns the same object when it has none. */
export function withoutImportValidation<T>(payload: T): T {
  if (!isValidatedOnImport(payload)) return payload
  const rest = { ...(payload as Record<string, unknown>) }
  delete rest[VALIDATED_ON_IMPORT_KEY]
  return rest as T
}

/**
 * Why this caller's import may not validate, or null when it may.
 *
 * The gates `cell.validate` passes (FRO-189), minus self-validation: the base
 * role for a validation, the project's `validationRoleFloor`, and
 * `validationNamedUsers`. Settings that could not be read are passed as null
 * and restrict nothing, which is how the `cell.validate` gates treat them too.
 */
export function importValidationRefusal(
  settings: WritePathSettings | null,
  callerRole: number,
  callerUsername: string,
): string | null {
  if (callerRole < ROLE.REVIEWER) return 'role too low to validate'
  const floorName = settings?.validationRoleFloor
  const floor = typeof floorName === 'string' ? FLOOR_LEVELS[floorName] : undefined
  if (floor !== undefined && callerRole < floor) {
    return `role too low to validate (project requires ${String(floorName)} or above)`
  }
  const named: unknown[] = Array.isArray(settings?.validationNamedUsers)
    ? settings.validationNamedUsers
    : []
  if (named.length > 0 && !named.includes(callerUsername)) {
    return `user '${callerUsername}' is not in the project's validator allowlist`
  }
  return null
}

/** `importValidationRefusal` for a route that has no settings in hand yet. */
export async function importValidationAllowed(
  db: AquillaDb,
  projectId: string,
  callerRole: number,
  callerUsername: string,
): Promise<boolean> {
  let settings: WritePathSettings | null = null
  try {
    settings = await makeRequestCache(db).writePathSettings(projectId)
  } catch {
    // Unreadable settings restrict nothing, as for `cell.validate`.
  }
  return importValidationRefusal(settings, callerRole, callerUsername) === null
}

/**
 * Statements that validate the flagged commits among `events`. Push them AFTER
 * the statements that project those commits, in the same transaction.
 *
 * Self-gating, so every write path can call it without knowing who won:
 *   - a commit counts only while it is still its cell's head, so one that lost
 *     its chain slot (AQU-1154) validates nothing;
 *   - an empty translation is never validated.
 * Idempotent under replay: the validator row is keyed per (cell, lane, user)
 * and both counters are derived from the rows, never incremented.
 */
export function buildImportValidationStmts(
  db: AquillaDb,
  events: readonly PersistedEvent<'target.cell.commit'>[],
): AquillaStatement[] {
  const flagged = events.filter((event) => isValidatedOnImport(event.payload))
  const stmts: AquillaStatement[] = []
  for (let offset = 0; offset < flagged.length; offset += IMPORT_VALIDATION_ROWS) {
    const rows = flagged.slice(offset, offset + IMPORT_VALIDATION_ROWS)
    const values = rows.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')
    const binds: unknown[] = []
    for (const event of rows) {
      if (!event.fileId || !event.cellId) {
        throw new Error(`target.cell.commit event ${event.id} is missing fileId or cellId`)
      }
      binds.push(event.projectId, event.fileId, event.cellId, event.id, event.author, event.serverTs)
    }
    // Both statements find the row by its primary-key prefix and then require
    // it to still hold this commit as its head.
    const heads = `(VALUES ${values}) AS v(project_id, file_id, cell_id, event_id, author, server_ts)
             JOIN cells head
               ON head.project_id = v.project_id AND head.file_id = v.file_id
              AND head.cell_id = v.cell_id AND head.side = 'target'
              AND head.event_id = v.event_id`
    stmts.push(
      db
        .prepare(
          `INSERT INTO cell_validators (
             project_id, file_id, cell_id, lane_id, event_id, username, decided_ts
           )
           SELECT head.project_id, head.file_id, head.cell_id, head.lane_id, head.event_id,
                  v.author, v.server_ts::bigint
             FROM ${heads}
            WHERE btrim(head.value) <> ''
           ON CONFLICT (project_id, file_id, cell_id, lane_id, username)
           DO UPDATE SET
             event_id   = excluded.event_id,
             decided_ts = excluded.decided_ts
           WHERE excluded.decided_ts > cell_validators.decided_ts`,
        )
        .bind(...binds),
    )
    stmts.push(
      db
        .prepare(
          `UPDATE cells c
              SET endorsement_count = counted.votes,
                  validated = CASE WHEN counted.votes >= counted.threshold THEN 1 ELSE 0 END
             FROM (
               SELECT head.project_id, head.file_id, head.cell_id, head.lane_id,
                      (SELECT COUNT(*) FROM cell_validators cv
                        WHERE cv.project_id = head.project_id AND cv.file_id = head.file_id
                          AND cv.cell_id = head.cell_id AND cv.lane_id = head.lane_id
                          AND cv.event_id = head.event_id)::integer AS votes,
                      ${effectiveThresholdSql('ps.validation_count', 'os.validation_count')} AS threshold
                 FROM ${heads}
                 LEFT JOIN project_settings ps ON ps.project_id = head.project_id
                 LEFT JOIN projects pr ON pr.id = head.project_id
                 LEFT JOIN org_settings os ON os.org_id = pr.org_id
             ) counted
            WHERE c.project_id = counted.project_id AND c.file_id = counted.file_id
              AND c.cell_id = counted.cell_id AND c.lane_id = counted.lane_id
              AND c.side = 'target'`,
        )
        .bind(...binds),
    )
  }
  return stmts
}
