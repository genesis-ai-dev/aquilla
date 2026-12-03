// One repaired cell: the app's own event insert, chain claim, and projection,
// then a validation restore only when the caller has already decided the
// footnote meaning is unchanged. No lane insert, no grant, no permission row.

import type { AquillaDb, AquillaStatement } from "../../db/shim/postgres"
import { allocateSeqRange, buildEventInsertStmt, buildSettleSeqRangeStmt } from "../../sync-worker/src/events/event-insert"
import { buildChainClaimStmt, eventQualifiedParentKey } from "../../sync-worker/src/events/chain-claims"
import { buildEventProjectionStmts, contentHash, type PersistedEvent } from "../../sync-worker/src/events/event-projection"
import { fileProgressRecomputeStmt, sectionsProgressRecomputeStmt } from "../../sync-worker/src/events/progress-projection"
import { uuidv7 } from "../../sync-worker/src/external/uuid"
import { REPAIR_AUTHOR } from "./types"

/** Same rule as the unexported countWords in event-projection.ts. */
export function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

export interface RepairWrite {
  projectId: string
  fileId: string
  cellId: string
  laneId: string
  laneTag: string
  parentEventId: string
  sourceEventId: string
  newValue: string
  /** True only after meaning_unchanged passed for a convert. */
  keepValidation: boolean
  priorValidated: number
  priorEndorsements: number
  priorValidatorTotal: number
  eventId?: string
  serverSeq: number
  serverTs: number
}

export interface ComposedRepair {
  statements: AquillaStatement[]
  eventId: string
  parentKey: string
  sql: string[]
}

const GRANT_SQL =
  /\b(?:INSERT|UPDATE|DELETE)\s+(?:INTO\s+|FROM\s+)?(?:public\.)?(lane_members|project_members|member_scopes|permissions|memberships|lane_grants)\b/i

/** Why this SQL must not run, or null when it only edits the one cell's repair. */
export function unsafeRepairSql(sql: readonly string[]): string | null {
  const joined = sql.join("\n")
  if (/\bINSERT\s+INTO\s+(?:public\.)?lanes\b/i.test(joined)) return "refusing to create a lane"
  const grant = GRANT_SQL.exec(joined)
  if (grant) return `refusing to change ${grant[1]}`
  if (/\bGRANT\b/i.test(joined)) return "refusing to grant"
  return null
}

function capturing(db: AquillaDb): { db: AquillaDb; sql: string[] } {
  const sql: string[] = []
  const seen = {
    prepare(query: string) {
      sql.push(query)
      return db.prepare(query)
    },
    batch: (stmts: AquillaStatement[]) => db.batch(stmts),
    exec: (query: string) => db.exec(query),
    close: () => db.close(),
    transaction: db.transaction?.bind(db),
  }
  return { db: seen as AquillaDb, sql }
}

export function composeRepairStatements(db: AquillaDb, write: RepairWrite): ComposedRepair {
  const { db: seen, sql } = capturing(db)
  const eventId = write.eventId ?? uuidv7()
  const tag = write.laneTag
  const payload: { value: string; sourceEventId: string; laneId: string; targetLang?: string } = {
    value: write.newValue,
    sourceEventId: write.sourceEventId,
    laneId: write.laneId,
  }
  if (tag) payload.targetLang = tag
  const parentKey = eventQualifiedParentKey(write.parentEventId, "target.cell.commit", payload)
  const event: PersistedEvent<"target.cell.commit"> = {
    id: eventId,
    schemaVersion: 1,
    projectId: write.projectId,
    fileId: write.fileId,
    cellId: write.cellId,
    parentId: write.parentEventId,
    kind: "target.cell.commit",
    author: REPAIR_AUTHOR,
    payload,
    clientTs: write.serverTs,
    serverTs: write.serverTs,
    serverSeq: write.serverSeq,
  }
  const statements: AquillaStatement[] = [
    buildEventInsertStmt(seen, {
      id: eventId,
      schemaVersion: 1,
      projectId: write.projectId,
      fileId: write.fileId,
      cellId: write.cellId,
      parentId: write.parentEventId,
      kind: "target.cell.commit",
      author: REPAIR_AUTHOR,
      payloadJson: JSON.stringify(payload),
      clientTs: write.serverTs,
      serverTs: write.serverTs,
      serverSeq: write.serverSeq,
    }),
    buildChainClaimStmt(seen, {
      projectId: write.projectId,
      fileId: write.fileId,
      cellId: write.cellId,
      parentKey,
    }, eventId),
  ]
  buildEventProjectionStmts(seen, event, statements, {
    chainGate: { projectId: write.projectId, fileId: write.fileId, cellId: write.cellId, parentKey },
  })
  if (write.keepValidation) {
    statements.push(
      seen
        .prepare(
          `UPDATE cells SET validated = ?, endorsement_count = ?
            WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'target'
              AND lane_id = ? AND event_id = ?`,
        )
        .bind(
          write.priorValidated,
          write.priorEndorsements,
          write.projectId,
          write.fileId,
          write.cellId,
          write.laneId,
          eventId,
        ),
    )
    statements.push(
      seen
        .prepare(
          `UPDATE cell_validators SET event_id = ?
            WHERE project_id = ? AND file_id = ? AND cell_id = ?
              AND lane_id = ? AND event_id = ?`,
        )
        .bind(eventId, write.projectId, write.fileId, write.cellId, write.laneId, write.parentEventId),
    )
  }
  statements.push(fileProgressRecomputeStmt(seen, write.projectId, write.fileId, write.serverTs))
  statements.push(sectionsProgressRecomputeStmt(seen, write.projectId, write.fileId, write.serverTs, [write.cellId]))
  statements.push(buildSettleSeqRangeStmt(seen, write.projectId, write.serverSeq))
  const problem = unsafeRepairSql(sql)
  if (problem) throw new Error(problem)
  if (!sql.some((query) => /INSERT\s+INTO\s+events\b/i.test(query))) throw new Error("repair did not build an event insert")
  return { statements, eventId, parentKey, sql }
}

export const LANDING_SQL = `SELECT
  (SELECT count(*) FROM cells
    WHERE project_id = ? AND file_id = ? AND cell_id = ? AND side = 'target' AND lane_id = ?
      AND event_id = ? AND value = ? AND value_html IS NULL
      AND last_editor = ? AND content_hash = ? AND word_count = ?
      AND source_event_id = ?
      AND validated = ? AND endorsement_count = ?) AS cell_ok,
  (SELECT count(*) FROM cell_validators
    WHERE project_id = ? AND file_id = ? AND cell_id = ? AND lane_id = ? AND event_id = ?) AS vals_on_head,
  (SELECT count(*) FROM cell_validators
    WHERE project_id = ? AND file_id = ? AND cell_id = ? AND lane_id = ?) AS vals_total,
  (SELECT event_id FROM chain_claims
    WHERE project_id = ? AND file_id = ? AND cell_id = ? AND parent_key = ?) AS claim`

export interface RepairLanding {
  cell_ok: number | string
  vals_on_head: number | string
  vals_total: number | string
  claim: string | null
}

export function assertRepairLanded(
  row: RepairLanding | null,
  keep: boolean,
  priorEndorsements: number,
  priorValidatorTotal: number,
  eventId: string,
): void {
  if (!row || Number(row.cell_ok) !== 1) throw new Error("ABORT: projection did not advance")
  if (row.claim !== eventId) throw new Error("ABORT: chain claim is not this repair")
  if (!keep) return
  if (Number(row.vals_on_head) !== priorEndorsements) throw new Error("ABORT: validators did not follow the new head")
  if (Number(row.vals_total) !== priorValidatorTotal) throw new Error("ABORT: validator rows were added or removed")
}

export async function writeRepairCell(
  db: AquillaDb,
  write: Omit<RepairWrite, "serverSeq" | "serverTs" | "eventId"> & { serverTs?: number },
): Promise<{ eventId: string; serverSeq: number }> {
  const serverSeq = await allocateSeqRange(db, write.projectId, 1)
  const serverTs = write.serverTs ?? Date.now()
  let eventId = ""
  if (!db.transaction) throw new Error("database handle cannot run a transaction")
  await db.transaction(async (tx) => {
    const composed = composeRepairStatements(tx, { ...write, serverSeq, serverTs })
    eventId = composed.eventId
    for (const statement of composed.statements) await statement.run()
    const row = await tx.prepare(LANDING_SQL).bind(
      write.projectId, write.fileId, write.cellId, write.laneId,
      composed.eventId, write.newValue, REPAIR_AUTHOR, contentHash(write.newValue), countWords(write.newValue),
      write.sourceEventId,
      write.keepValidation ? write.priorValidated : 0,
      write.keepValidation ? write.priorEndorsements : 0,
      write.projectId, write.fileId, write.cellId, write.laneId, composed.eventId,
      write.projectId, write.fileId, write.cellId, write.laneId,
      write.projectId, write.fileId, write.cellId, composed.parentKey,
    ).first<RepairLanding>()
    assertRepairLanded(row, write.keepValidation, write.priorEndorsements, write.priorValidatorTotal, composed.eventId)
  })
  return { eventId, serverSeq }
}
