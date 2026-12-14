// [Pen test 2026-12-14] Removing a member must end their WRITE access on
// every write route, not only POST /events.
//
// events/membership.ts promises "Writes: refused immediately" for a removed
// member whose sync token (15-minute TTL) is still valid. POST /events kept
// that promise (membership-revocation.test.ts); the routes that write without
// going through it — bulk import, batch publish, source upload, audio and
// cell-attachment uploads/deletes — checked the token alone. These tests pin
// the same contract on those routes:
//
//   - removed member + still-valid token            → 403 "membership revoked"
//   - live role lowered below the route's floor      → 403 "role downgraded…"
//   - live role lowered but still at the route floor → allowed (no friction)
//   - src:"platform" tokens                          → exempt, as on POST /events

import { describe, it, expect } from "vitest"
import { handleBulkImportRequest } from "../events/import-route"
import { handleCellAttachmentRequest } from "../cell-attachments"
import type { CellAttachmentsEnv } from "../cell-attachments"
import { liveWriteGrantRefusal } from "../events/membership"
import { makeTestDb } from "./helpers/pg-test-db"
import { makeTestToken } from "./helpers/auth"

const SECRET = "test-secret"
const PROJECT = "p-removed"
const FILE = "f-removed"

async function dbWithMember(roleLevel: number | null) {
  const { db } = await makeTestDb({
    projects: [{ id: PROJECT, name: "Removed", created_by: 99 }],
    files: [{ id: FILE, project_id: PROJECT, name: "Genesis", event_id: "ev-f" }],
    ...(roleLevel === null
      ? {}
      : { project_members: [{ project_id: PROJECT, user_id: 1, role_level: roleLevel, granted_by: 99 }] }),
  })
  return db
}

function importRequest(token: string): Request {
  return new Request("https://worker/import", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      projectId: PROJECT,
      fileId: FILE,
      cells: [{ id: "evt-1", cellId: "cell-1", value: "In the beginning" }],
    }),
  })
}

function stubBucket() {
  const store = new Map<string, ArrayBuffer>()
  return {
    async put(key: string, value: ArrayBuffer | Uint8Array) {
      store.set(key, value instanceof Uint8Array ? value.slice().buffer : value)
    },
    async get() { return null },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k)
    },
    keys: () => [...store.keys()],
    seed: (key: string) => store.set(key, new ArrayBuffer(1)),
  }
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const OBJECT = "0198abc1-2345-7def-89ab-0123456789ab.png"
const ATTACHMENT_URL = `https://sync.test/attachments/${PROJECT}/${FILE}/${OBJECT}`

describe("[Pen test 2026-12-14] write routes re-check membership live", () => {
  it("POST /import refuses a removed Project Lead whose token is still valid", async () => {
    const db = await dbWithMember(null)
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 500 })
    const res = await handleBulkImportRequest(importRequest(token), { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET })
    expect(res?.status).toBe(403)
    expect(await res?.text()).toBe("membership revoked")
    const events = await db.prepare(`SELECT id FROM events WHERE project_id = ?`).bind(PROJECT).all()
    expect(events.results).toHaveLength(0)
  })

  it("POST /import refuses a lead demoted to Contributor before the token expired", async () => {
    const db = await dbWithMember(400)
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 500 })
    const res = await handleBulkImportRequest(importRequest(token), { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET })
    expect(res?.status).toBe(403)
    expect(await res?.text()).toBe("role downgraded since token was issued")
  })

  it("POST /import still accepts a current Project Lead", async () => {
    const db = await dbWithMember(500)
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 500 })
    const res = await handleBulkImportRequest(importRequest(token), { AQUILLA_PG: db, SYNC_SECRET_KEY: SECRET })
    expect(res?.status).toBe(200)
  })

  it("attachment PUT refuses a removed Contributor and stores nothing", async () => {
    const db = await dbWithMember(null)
    const bucket = stubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 400 })
    const res = await handleCellAttachmentRequest(
      new Request(ATTACHMENT_URL, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/png" },
        body: PNG,
      }),
      { SNAPSHOTS: bucket, SYNC_SECRET_KEY: SECRET, AQUILLA_PG: db } as unknown as CellAttachmentsEnv,
    )
    expect(res?.status).toBe(403)
    expect(bucket.keys()).toHaveLength(0)
  })

  it("attachment DELETE refuses a removed Contributor and keeps the object", async () => {
    const db = await dbWithMember(null)
    const bucket = stubBucket()
    const key = `projects/${PROJECT}/files/${FILE}/attachments/${OBJECT}`
    bucket.seed(key)
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 400 })
    const res = await handleCellAttachmentRequest(
      new Request(ATTACHMENT_URL, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }),
      { SNAPSHOTS: bucket, SYNC_SECRET_KEY: SECRET, AQUILLA_PG: db } as unknown as CellAttachmentsEnv,
    )
    expect(res?.status).toBe(403)
    expect(await res?.text()).toBe("membership revoked")
    expect(bucket.keys()).toContain(key)
  })

  it("attachment PUT still accepts a lead lowered to Contributor (the route's own floor)", async () => {
    const db = await dbWithMember(400)
    const bucket = stubBucket()
    const token = await makeTestToken(SECRET, { projectId: PROJECT, fileId: FILE, role: 500 })
    const res = await handleCellAttachmentRequest(
      new Request(ATTACHMENT_URL, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/png" },
        body: PNG,
      }),
      { SNAPSHOTS: bucket, SYNC_SECRET_KEY: SECRET, AQUILLA_PG: db } as unknown as CellAttachmentsEnv,
    )
    expect(res?.status).toBe(200)
  })
})

describe("liveWriteGrantRefusal", () => {
  it("exempts platform and support tokens, which have no membership rows", async () => {
    const db = await dbWithMember(null)
    expect(await liveWriteGrantRefusal(db, { projectId: PROJECT, userId: 1, src: "platform" }, 500)).toBeNull()
    expect(await liveWriteGrantRefusal(db, { projectId: PROJECT, userId: 1, support: true }, 500)).toBeNull()
    expect(await liveWriteGrantRefusal(db, { projectId: PROJECT, userId: 1 }, 500)).toBe("membership revoked")
  })
})
