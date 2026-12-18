import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import type { OrgFileNodeDto, OrgFilesPayload } from "../../../shared/org-files"
import app from "../index"
import { FIXTURE_ORG_ID, seedAccessFixture, type FixtureUser } from "./helpers/access-fixture"
import { authHeader, jwtFor } from "./helpers/db"

async function getFiles(viewer: FixtureUser, orgId = FIXTURE_ORG_ID) {
  const res = await app.request(
    `/api/v2/orgs/${orgId}/files`,
    { headers: authHeader(await jwtFor(viewer)) },
    env,
  )
  return {
    status: res.status,
    body: (await res.json()) as OrgFilesPayload & { error?: string },
  }
}

async function reqJson<T = Record<string, unknown>>(
  viewer: FixtureUser,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  orgId = FIXTURE_ORG_ID,
) {
  const res = await app.request(
    `/api/v2/orgs/${orgId}/files${path}`,
    {
      method,
      headers: authHeader(await jwtFor(viewer)),
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  )
  return { status: res.status, body: (await res.json()) as T & { error?: string } }
}

beforeEach(async () => {
  await seedAccessFixture()
})

describe("auth-worker /api/v2/orgs/:orgId/files", () => {
  it("supports empty read, folder creation, upload, move, project assignment, settings, reconnect, and delete", async () => {
    const empty = await getFiles("owner")
    expect(empty.status).toBe(200)
    expect(empty.body.canManage).toBe(true)
    expect(empty.body.nodes).toEqual([])
    expect(empty.body.projects.map((p) => p.id)).toEqual(["p1", "p2", "p3"])

    const mkFolder = await reqJson<{ node: OrgFileNodeDto }>("owner", "POST", "/folders", {
      name: "Handouts",
    })
    expect(mkFolder.status).toBe(201)
    expect(mkFolder.body.node.kind).toBe("folder")
    const folderId = mkFolder.body.node.id

    const form = new FormData()
    form.set("file", new File(["hello world"], "Prayer-Card.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }))
    const upRes = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/upload`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await jwtFor("owner")}` },
        body: form,
      },
      env,
    )
    expect(upRes.status).toBe(201)
    const upBody = (await upRes.json()) as { node: OrgFileNodeDto }
    expect(upBody.node.name).toBe("Prayer-Card.docx")
    expect(upBody.node.byteSize).toBe(11)
    const fileId = upBody.node.id

    const movedIn = await reqJson<{ node: OrgFileNodeDto }>(
      "maintainer",
      "PATCH",
      `/${fileId}/move`,
      { parentId: folderId },
    )
    expect(movedIn.status).toBe(200)
    expect(movedIn.body.node.parentId).toBe(folderId)

    const assigned = await reqJson<{ ok: boolean; uses: string[] }>(
      "owner",
      "PUT",
      `/${folderId}/projects/p1`,
      { enabled: true },
    )
    expect(assigned.status).toBe(200)
    expect(assigned.body.uses).toEqual(["p1"])

    const settingsUpdated = await reqJson<{ node: OrgFileNodeDto }>(
      "maintainer",
      "PATCH",
      `/${folderId}/settings`,
      { saveBack: false, adminsOnly: true },
    )
    expect(settingsUpdated.status).toBe(200)
    expect(settingsUpdated.body.node.saveBack).toBe(false)
    expect(settingsUpdated.body.node.adminsOnly).toBe(true)

    const movedOut = await reqJson<{ node: OrgFileNodeDto }>(
      "owner",
      "PATCH",
      `/${fileId}/move`,
      { parentId: null },
    )
    expect(movedOut.status).toBe(200)
    expect(movedOut.body.node.parentId).toBeNull()

    const del = await reqJson<{ ok: boolean }>("owner", "DELETE", `/${folderId}`)
    expect(del.status).toBe(200)
    expect(del.body.ok).toBe(true)

    const after = await getFiles("owner")
    expect(after.body.nodes.map((n) => n.id)).toEqual([fileId])
  })

  it("enforces connected-folder boundaries and reconnect", async () => {
    await env.AQUILLA_PG
      .prepare(
        `INSERT INTO org_file_nodes
           (id, org_id, parent_id, kind, name, source_provider, source_status, created_by)
         VALUES
           ('drive-1', 1, NULL, 'folder', 'Bible-Study-Series', 'google_drive', 'lost', 1),
           ('drive-child', 1, 'drive-1', 'file', 'Luke-01.docx', NULL, 'connected', 1),
           ('plain-1', 1, NULL, 'folder', 'Archive', NULL, 'connected', 1),
           ('root-file', 1, NULL, 'file', 'Brief.md', NULL, 'connected', 1)`,
      )
      .run()

    // Child inside Google Drive cannot move out or be deleted.
    const outRes = await reqJson("owner", "PATCH", "/drive-child/move", { parentId: null })
    expect(outRes.status).toBe(409)
    expect(outRes.body.error).toBe("connected_child")

    const delChild = await reqJson("owner", "DELETE", "/drive-child")
    expect(delChild.status).toBe(409)

    // External root file cannot drop or upload into connected folder.
    const inRes = await reqJson("owner", "PATCH", "/root-file/move", { parentId: "drive-1" })
    expect(inRes.status).toBe(409)
    expect(inRes.body.error).toBe("connected_target")

    const uploadIntoDrive = new FormData()
    uploadIntoDrive.set("parentId", "drive-1")
    uploadIntoDrive.set("file", new File(["x"], "test.docx"))
    const upBlocked = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/upload`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await jwtFor("owner")}` },
        body: uploadIntoDrive,
      },
      env,
    )
    expect(upBlocked.status).toBe(409)

    // Connected folder itself CAN move and reconnect.
    const moveDrive = await reqJson<{ node: OrgFileNodeDto }>("owner", "PATCH", "/drive-1/move", {
      parentId: "plain-1",
    })
    expect(moveDrive.status).toBe(200)
    expect(moveDrive.body.node.parentId).toBe("plain-1")

    const reconnected = await reqJson<{ node: OrgFileNodeDto }>(
      "owner",
      "PATCH",
      "/drive-1/settings",
      { reconnect: true },
    )
    expect(reconnected.status).toBe(200)
    expect(reconnected.body.node.sourceStatus).toBe("connected")
  })

  it("scopes Project Leads to non-restricted folders and projects they lead, and blocks Contributors", async () => {
    await env.AQUILLA_PG
      .prepare(
        `INSERT INTO org_file_nodes
           (id, org_id, parent_id, kind, name, source_provider, admins_only, created_by)
         VALUES
           ('pub-folder', 1, NULL, 'folder', 'Public-Series', 'google_drive', false, 1),
           ('priv-folder', 1, NULL, 'folder', 'Partner-Notes', 'google_drive', true, 1),
           ('priv-file', 1, 'priv-folder', 'file', 'Secret.docx', NULL, false, 1)`,
      )
      .run()

    // `direct_above` leads p1 (role 600), has only contributor (400) on p2, no access on p3.
    const leadView = await getFiles("direct_above")
    expect(leadView.status).toBe(200)
    expect(leadView.body.canManage).toBe(false)
    expect(leadView.body.nodes.map((n) => n.id)).toEqual(["pub-folder"])
    expect(leadView.body.projects.map((p) => p.id)).toEqual(["p1"])

    // Project Lead can toggle project use for p1 on visible folder, denied on p2 and on adminsOnly folder.
    const okToggle = await reqJson("direct_above", "PUT", "/pub-folder/projects/p1", {
      enabled: true,
    })
    expect(okToggle.status).toBe(200)

    const siblingDenied = await reqJson("direct_above", "PUT", "/pub-folder/projects/p2", {
      enabled: true,
    })
    expect(siblingDenied.status).toBe(403)

    const privDenied = await reqJson("direct_above", "PUT", "/priv-folder/projects/p1", {
      enabled: true,
    })
    expect(privDenied.status).toBe(403)

    const createDenied = await reqJson("direct_above", "POST", "/folders", {
      name: "Nope",
    })
    expect(createDenied.status).toBe(403)

    // Contributor (`org_contrib`) cannot access org files surface.
    const contribView = await getFiles("org_contrib")
    expect(contribView.status).toBe(403)
  })
})
