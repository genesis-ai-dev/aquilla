import { describe, expect, it } from "vitest"
import type { AquillaDb, AquillaStatement } from "../../db/shim/postgres"
import { composeRepairStatements, unsafeRepairSql } from "./write-cell"
import { REPAIR_AUTHOR } from "./types"

function recordingDb(): { db: AquillaDb; binds: unknown[][] } {
  const binds: unknown[][] = []
  const meta = { changes: 0, rows_written: 0, rows_read: 0, last_row_id: 0, duration: 0, served_by: "test" }
  const statement: AquillaStatement = {
    bind(...args: unknown[]) {
      binds.push(args)
      return statement
    },
    all: async () => ({ results: [], success: true, meta }),
    run: async () => ({ results: [], success: true, meta }),
    first: async () => null,
    raw: async () => [],
  }
  const db: AquillaDb = {
    prepare() {
      return statement
    },
    batch: async () => [],
    exec: async () => ({ count: 0, duration: 0 }),
    close: async () => {},
  }
  return { db, binds }
}

const write = {
  projectId: "proj-example",
  fileId: "file-example",
  cellId: "cell-example",
  laneId: "lane-example-0001",
  laneTag: "ex",
  parentEventId: "evt-live",
  sourceEventId: "src-head",
  newValue: String.raw`Example river text \f + \fr 1:1 \ft example note\f* continues.`,
  priorValidated: 1,
  priorEndorsements: 2,
  priorValidatorTotal: 2,
  serverSeq: 40,
  serverTs: 1_700_000_000_000,
}

describe("composeRepairStatements", () => {
  it("authors system-repair and does not grant, create a lane, or touch permissions", () => {
    const recorded = recordingDb()
    const composed = composeRepairStatements(recorded.db, { ...write, keepValidation: false })
    const sql = composed.sql.join("\n")
    expect(unsafeRepairSql(composed.sql)).toBeNull()
    expect(sql).toMatch(/INSERT\s+INTO\s+events\b/i)
    expect(sql).not.toMatch(/INSERT\s+INTO\s+lanes\b/i)
    expect(sql).not.toMatch(/\bGRANT\b/i)
    expect(sql).not.toMatch(/lane_members|project_members|member_scopes|permissions|lane_grants/i)
    expect(recorded.binds.flat()).toContain(REPAIR_AUTHOR)
    expect(sql.includes(REPAIR_AUTHOR)).toBe(false)
    expect(sql).not.toMatch(/UPDATE\s+cells\s+SET\s+validated/i)
  })

  it("restores validation only when keepValidation is set", () => {
    const kept = composeRepairStatements(recordingDb().db, { ...write, keepValidation: true })
    const sql = kept.sql.join("\n")
    expect(sql).toMatch(/UPDATE\s+cells\s+SET\s+validated/i)
    expect(sql).toMatch(/UPDATE\s+cell_validators\s+SET\s+event_id/i)
    expect(unsafeRepairSql(kept.sql)).toBeNull()
  })
})

describe("unsafeRepairSql", () => {
  it("refuses lane inserts, membership writes, and grants", () => {
    expect(unsafeRepairSql(["INSERT INTO lanes (id) VALUES (?)"])).toMatch(/lane/)
    expect(unsafeRepairSql(["UPDATE lane_members SET role = ?"])).toMatch(/lane_members/)
    expect(unsafeRepairSql(["GRANT SELECT ON cells TO someone"])).toMatch(/grant/i)
  })
})
