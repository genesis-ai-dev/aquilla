// Kinds only the server writes must be refused on POST /events, whatever the
// caller's role (role-policy.ts::SERVER_ONLY_KINDS).
//
// WHY: link-sync builds `source.cell.mirror`, `file.mirror` and
// `link.cursor.advance` in-process, and auth-worker inserts
// `project.link-source` itself. Their role floors were only nominal, so a
// Maintainer's ordinary sync token cleared them: a posted mirror rewrote a
// source cell past the live-mirror lock, and a large `upstream.seq` made every
// later real mirror of that cell a no-op.

import { describe, it, expect } from "vitest"
import { vi } from "vitest"

vi.mock("partyserver", () => ({
  getServerByName: vi.fn().mockResolvedValue({
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  }),
}))

import { handleEventsWriteRequest } from "../events/route"
import { authorize } from "../events/authorize"
import { buildEventProjectionStmts, type PersistedEvent } from "../events/event-projection"
import { SERVER_ONLY_KINDS } from "../events/role-policy"
import { makeTestDb, type TestDb } from "./helpers/pg-test-db"
import { makeTestToken } from "./helpers/auth"
import type { EventKind, RawEvent } from "../events/types"

const SECRET = "test-secret"
const PROJECT = "proj-downstream"
const FILE = "file-x"
const UPSTREAM = { projectId: "proj-up", cellId: "cell-1", eventId: "up-1", seq: 1, side: "source" as const, contentHash: "x" }

interface EventsResponse {
  accepted: Array<{ id: string }>
  rejected: Array<{ id: string; status: number; reason: string }>
}

async function postEvents(db: AquillaDb, events: RawEvent[], role: number): Promise<EventsResponse> {
  const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role })
  const req = new Request("https://worker/events", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ events }),
  })
  const res = await handleEventsWriteRequest(req, { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET })
  expect(res).not.toBeNull()
  return (await res!.json()) as EventsResponse
}

let _seq = 0
function nextId(): string {
  _seq += 1
  return `srv-only-evt-${_seq}`
}

async function apply(t: TestDb, event: PersistedEvent): Promise<void> {
  const stmts: AquillaStatement[] = []
  buildEventProjectionStmts(t.db, event, stmts)
  await t.db.batch(stmts)
}

/** A live-linked downstream project with one mirrored source cell. */
async function seedMirroredCell(t: TestDb): Promise<void> {
  await t.pg.query(
    `INSERT INTO projects (id, name, created_by, source_project_id, source_link_mode) VALUES ($1, 'B', 1, 'proj-up', 'live')`,
    [PROJECT],
  )
  await t.pg.query(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES ($1, 1, 700, 1)`,
    [PROJECT],
  )
  await apply(t, {
    id: nextId(), schemaVersion: 1, projectId: PROJECT, fileId: FILE, cellId: null, parentId: null,
    kind: "file.create", author: "importer", payload: { name: "F", fileType: "codex" }, clientTs: 1, serverTs: 1, serverSeq: 1,
  })
  await apply(t, {
    id: nextId(), schemaVersion: 1, projectId: PROJECT, fileId: FILE, cellId: "cell-1", parentId: null,
    kind: "source.cell.mirror", author: "link-sync",
    payload: { value: "mirrored text", upstream: UPSTREAM },
    clientTs: 1, serverTs: 1, serverSeq: 2,
  })
}

async function sourceCell(t: TestDb): Promise<{ value: string; upstream_seq: string | number | null; tombstoned_at: unknown } | undefined> {
  const row = await t.pg.query<{ value: string; upstream_seq: string | number | null; tombstoned_at: unknown }>(
    `SELECT value, upstream_seq, tombstoned_at FROM cells WHERE project_id = $1 AND file_id = $2 AND cell_id = 'cell-1' AND side = 'source'`,
    [PROJECT, FILE],
  )
  return row.rows[0]
}

describe("server-only event kinds on POST /events", () => {
  for (const role of [600, 700]) {
    it(`refuses a posted source.cell.mirror from role ${role} and leaves the mirrored cell alone`, async () => {
      const t = await makeTestDb()
      try {
        await seedMirroredCell(t)
        const before = await sourceCell(t)

        const result = await postEvents(t.db, [
          {
            id: nextId(), schemaVersion: 1, kind: "source.cell.mirror", projectId: PROJECT, fileId: FILE, cellId: "cell-1",
            parentId: null, author: "mallory",
            // A huge seq would also make every later real mirror a no-op.
            payload: { value: "forged source text", upstream: { ...UPSTREAM, eventId: "forged", seq: 9_000_000_000 } },
            clientTs: 1000,
          },
        ], role)

        expect(result.accepted).toHaveLength(0)
        expect(result.rejected).toHaveLength(1)
        expect(result.rejected[0]!.status).toBe(403)

        const after = await sourceCell(t)
        expect(after?.value).toBe("mirrored text")
        expect(String(after?.upstream_seq)).toBe(String(before?.upstream_seq))
      } finally {
        await t.close()
      }
    })
  }

  it("refuses a posted tombstoning mirror", async () => {
    const t = await makeTestDb()
    try {
      await seedMirroredCell(t)
      const result = await postEvents(t.db, [
        {
          id: nextId(), schemaVersion: 1, kind: "source.cell.mirror", projectId: PROJECT, fileId: FILE, cellId: "cell-1",
          parentId: null, author: "mallory",
          payload: { value: "", deleted: true, upstream: { ...UPSTREAM, eventId: "forged", seq: 2 } },
          clientTs: 1000,
        },
      ], 700)
      expect(result.accepted).toHaveLength(0)
      expect(result.rejected[0]!.status).toBe(403)
      expect((await sourceCell(t))?.tombstoned_at).toBeNull()
    } finally {
      await t.close()
    }
  })

  it("refuses file.mirror and link.cursor.advance, and writes no event row", async () => {
    const t = await makeTestDb()
    try {
      await seedMirroredCell(t)
      const fileMirrorId = nextId()
      const cursorId = nextId()
      const result = await postEvents(t.db, [
        {
          id: fileMirrorId, schemaVersion: 1, kind: "file.mirror", projectId: PROJECT, fileId: FILE,
          parentId: null, author: "mallory",
          payload: { name: "renamed by a client", upstream: { projectId: "proj-up", fileId: "up-file", eventId: "up-f1", seq: 5 } },
          clientTs: 1000,
        } as RawEvent,
        {
          id: cursorId, schemaVersion: 1, kind: "link.cursor.advance", projectId: PROJECT, fileId: FILE,
          parentId: null, author: "mallory",
          payload: { upstreamProjectId: "proj-up", fromSeq: 0, toSeq: 99, cellCount: 12 },
          clientTs: 1000,
        } as RawEvent,
      ], 700)

      expect(result.accepted).toHaveLength(0)
      expect(result.rejected.map((r) => r.status)).toEqual([403, 403])

      const events = await t.pg.query<{ id: string }>(`SELECT id FROM events WHERE id = ANY($1)`, [[fileMirrorId, cursorId]])
      expect(events.rows).toHaveLength(0)
      const file = await t.pg.query<{ name: string }>(`SELECT name FROM files WHERE id = $1`, [FILE])
      expect(file.rows[0]?.name).toBe("F")
    } finally {
      await t.close()
    }
  })

  it("authorize() refuses every server-only kind for an Owner token", async () => {
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 700 })
    expect([...SERVER_ONLY_KINDS].sort()).toEqual(
      ["file.mirror", "link.cursor.advance", "project.link-source", "source.cell.mirror"],
    )
    for (const kind of SERVER_ONLY_KINDS) {
      const raw = {
        id: nextId(), schemaVersion: 1, kind, projectId: PROJECT, fileId: FILE, cellId: "cell-1",
        parentId: null, author: "mallory", payload: {}, clientTs: 1,
      } as unknown as RawEvent<EventKind>
      const result = await authorize(token, raw, SECRET)
      expect(result.ok, kind).toBe(false)
      if (!result.ok) expect(result.status, kind).toBe(403)
    }
  })

  it("still accepts an ordinary source edit from the same token", async () => {
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 700 })
    const raw: RawEvent = {
      id: nextId(), schemaVersion: 1, kind: "source.cell.commit", projectId: PROJECT, fileId: FILE, cellId: "cell-1",
      parentId: null, author: "alice", payload: { value: "edit" }, clientTs: 1,
    }
    expect((await authorize(token, raw, SECRET)).ok).toBe(true)
  })
})

describe("file.mirror projection", () => {
  it("does not rewrite a file row that belongs to another project", async () => {
    const t = await makeTestDb()
    try {
      await t.pg.query(`INSERT INTO projects (id, name, created_by) VALUES ('proj-victim', 'V', 1), ('proj-other', 'O', 1)`)
      await apply(t, {
        id: nextId(), schemaVersion: 1, projectId: "proj-victim", fileId: "victim-file", cellId: null, parentId: null,
        kind: "file.create", author: "importer", payload: { name: "Victim", fileType: "codex" }, clientTs: 1, serverTs: 1, serverSeq: 1,
      })
      await apply(t, {
        id: nextId(), schemaVersion: 1, projectId: "proj-other", fileId: "victim-file", cellId: null, parentId: null,
        kind: "file.mirror", author: "link-sync",
        payload: { name: "Overwritten", upstream: { projectId: "proj-up", fileId: "up-file", eventId: "up-f1", seq: 1 } },
        clientTs: 2, serverTs: 2, serverSeq: 1,
      } as PersistedEvent)

      const file = await t.pg.query<{ name: string; project_id: string }>(`SELECT name, project_id FROM files WHERE id = 'victim-file'`)
      expect(file.rows[0]).toEqual({ name: "Victim", project_id: "proj-victim" })
    } finally {
      await t.close()
    }
  })

  it("still renames a mirrored file inside its own project", async () => {
    const t = await makeTestDb()
    try {
      await t.pg.query(`INSERT INTO projects (id, name, created_by) VALUES ($1, 'B', 1)`, [PROJECT])
      const mirror = (name: string, seq: number): PersistedEvent => ({
        id: nextId(), schemaVersion: 1, projectId: PROJECT, fileId: FILE, cellId: null, parentId: null,
        kind: "file.mirror", author: "link-sync",
        payload: { name, upstream: { projectId: "proj-up", fileId: "up-file", eventId: `up-f${seq}`, seq } },
        clientTs: seq, serverTs: seq, serverSeq: seq,
      } as PersistedEvent)
      await apply(t, mirror("First", 1))
      await apply(t, mirror("Renamed upstream", 2))
      const file = await t.pg.query<{ name: string }>(`SELECT name FROM files WHERE id = $1`, [FILE])
      expect(file.rows[0]?.name).toBe("Renamed upstream")
    } finally {
      await t.close()
    }
  })
})
