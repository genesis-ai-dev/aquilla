import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import type {
  OrgFileExportPreviewPayload,
  OrgFileNodeDto,
  OrgFilesPayload,
  OrgFileVersionDto,
} from "../../../shared/org-files"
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

  it("manages versions, R2 content reads, and file archiving/restoring", async () => {
    const formV1 = new FormData()
    formV1.set("file", new File(["version one"], "Study-Guide.txt", { type: "text/plain" }))
    const upRes = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/upload`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await jwtFor("owner")}` },
        body: formV1,
      },
      env,
    )
    expect(upRes.status).toBe(201)
    const upBody = (await upRes.json()) as { node: OrgFileNodeDto }
    const fileId = upBody.node.id
    expect(upBody.node.versionNumber).toBe(1)
    expect(upBody.node.updatedByName).toBe("owner")

    // Replace with v2 uploaded by maintainer with diffSummary.
    const formV2 = new FormData()
    formV2.set("file", new File(["version two\nsecond line"], "Updated-Name.txt", { type: "text/plain" }))
    formV2.set(
      "diffSummary",
      JSON.stringify({
        added: 1,
        updated: 1,
        removed: 0,
        unitCount: 2,
        byteDelta: 12,
        unchanged: false,
      }),
    )
    const repRes = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/${fileId}/versions`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await jwtFor("maintainer")}` },
        body: formV2,
      },
      env,
    )
    expect(repRes.status).toBe(201)
    const repBody = (await repRes.json()) as {
      node: OrgFileNodeDto
      version: OrgFileVersionDto
    }
    // Same extension keeps node name, bumps version and records uploader.
    expect(repBody.node.name).toBe("Study-Guide.txt")
    expect(repBody.node.versionNumber).toBe(2)
    expect(repBody.node.updatedByName).toBe("maintainer")
    expect(repBody.version.versionNumber).toBe(2)
    expect(repBody.version.uploadedByName).toBe("maintainer")
    expect(repBody.version.diffSummary).toEqual({
      added: 1,
      updated: 1,
      removed: 0,
      unitCount: 2,
      byteDelta: 12,
      unchanged: false,
    })

    // Fetch version history newest-first.
    const histRes = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/${fileId}/versions`,
      { headers: authHeader(await jwtFor("owner")) },
      env,
    )
    expect(histRes.status).toBe(200)
    const histBody = (await histRes.json()) as { versions: OrgFileVersionDto[] }
    expect(histBody.versions.map((v) => v.versionNumber)).toEqual([2, 1])
    expect(histBody.versions[1]?.uploadedByName).toBe("owner")

    // Head content returns v2; v1 endpoint returns v1 bytes.
    const headContent = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/${fileId}/content`,
      { headers: authHeader(await jwtFor("owner")) },
      env,
    )
    expect(headContent.status).toBe(200)
    expect(headContent.headers.get("X-Org-File-Version")).toBe("2")
    expect(await headContent.text()).toBe("version two\nsecond line")

    const v1Content = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/${fileId}/versions/1/content`,
      { headers: authHeader(await jwtFor("owner")) },
      env,
    )
    expect(v1Content.status).toBe(200)
    expect(v1Content.headers.get("X-Org-File-Version")).toBe("1")
    expect(await v1Content.text()).toBe("version one")

    // OPS-68: the content route never hands these bytes to a browser as active
    // content, whatever the uploader labelled them.
    for (const res of [headContent, v1Content]) {
      expect(res.headers.get("Content-Type")).toBe("text/plain")
      expect(res.headers.get("Content-Disposition")).toBe(
        "attachment; filename*=UTF-8''Study-Guide.txt",
      )
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff")
    }

    // Archive hides file from default listing, updates archivedCount, blocks version replace, and restores cleanly.
    const archRes = await reqJson<{ node: OrgFileNodeDto }>(
      "owner",
      "PATCH",
      `/${fileId}/archive`,
      { archived: true },
    )
    expect(archRes.status).toBe(200)
    expect(archRes.body.node.archivedAt).not.toBeNull()

    const defaultList = await getFiles("owner")
    expect(defaultList.body.archivedCount).toBe(1)
    expect(defaultList.body.nodes).toEqual([])

    const archivedListRes = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files?includeArchived=1`,
      { headers: authHeader(await jwtFor("owner")) },
      env,
    )
    const archivedList = (await archivedListRes.json()) as OrgFilesPayload
    expect(archivedList.nodes.map((n) => n.id)).toEqual([fileId])

    const formWhileArchived = new FormData()
    formWhileArchived.set("file", new File(["blocked"], "x.txt", { type: "text/plain" }))
    const blockedReplace = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/${fileId}/versions`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await jwtFor("owner")}` },
        body: formWhileArchived,
      },
      env,
    )
    expect(blockedReplace.status).toBe(409)

    const restoreRes = await reqJson<{ node: OrgFileNodeDto }>(
      "owner",
      "PATCH",
      `/${fileId}/archive`,
      { archived: false },
    )
    expect(restoreRes.status).toBe(200)
    expect(restoreRes.body.node.archivedAt).toBeNull()
    const restoredList = await getFiles("owner")
    expect(restoredList.body.archivedCount).toBe(0)
    expect(restoredList.body.nodes.map((n) => n.id)).toEqual([fileId])

    // Connected-folder child cannot be replaced manually.
    await env.AQUILLA_PG
      .prepare(
        `INSERT INTO org_file_nodes
           (id, org_id, parent_id, kind, name, source_provider, created_by)
         VALUES
           ('drive-root', 1, NULL, 'folder', 'Drive', 'google_drive', 1),
           ('drive-doc', 1, 'drive-root', 'file', 'Doc.txt', NULL, 1)`,
      )
      .run()
    const connForm = new FormData()
    connForm.set("file", new File(["v2"], "Doc.txt", { type: "text/plain" }))
    const connReplace = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/drive-doc/versions`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await jwtFor("owner")}` },
        body: connForm,
      },
      env,
    )
    expect(connReplace.status).toBe(409)
  })

  it("previews project exports using Lane 0 only and enforces Project Lead scoping", async () => {
    const db = env.AQUILLA_PG
    await db
      .prepare(
        `INSERT INTO org_file_nodes
           (id, org_id, parent_id, kind, name, admins_only, created_by)
         VALUES
           ('org-doc', 1, NULL, 'file', 'Luke-Study-01.docx', false, 1),
           ('org-secret', 1, NULL, 'file', 'Secret.docx', true, 1)`,
      )
      .run()

    // Seed two target lanes in p1 (Lane 0 = French with legacy_tag '', Lane 1 = Spanish alt)
    // plus a matching project file (`files` matches by exact name).
    await db
      .prepare(
        `INSERT INTO lanes (id, project_id, role, language, name, lang_code, legacy_tag, position)
         VALUES
           ('ln-src', 'p1', 'source', 'English', 'Source', 'en', NULL, 0),
           ('ln-0', 'p1', 'target', 'French', 'French Primary', 'fr', '', 0),
           ('ln-1', 'p1', 'target', 'Spanish', 'Spanish Secondary', 'es', 'es-alt', 1)`,
      )
      .run()

    await db
      .prepare(
        `INSERT INTO files (id, project_id, name, kind, event_id, updated_at, meta)
         VALUES ('pf-1', 'p1', 'Renamed-In-Project.docx', 'docx', 'ev-f1', 100, ?)`,
      )
      .bind(
        JSON.stringify({
          aquillaImport: { origin: { kind: "org-file", orgId: 1, nodeId: "org-doc", versionNumber: 1 } },
        }),
      )
      .run()

    await db
      .prepare(
        `INSERT INTO cells
           (project_id, file_id, cell_id, side, value, anchor_cell_id, event_id, last_edit_at, lane_id)
         VALUES
           ('p1', 'pf-1', 'c1', 'source', 'In the beginning', NULL, 'ev-1', 1, 'ln-src'),
           ('p1', 'pf-1', 'c2', 'source', 'Second paragraph', 'c1', 'ev-2', 2, 'ln-src'),
           ('p1', 'pf-1', 'c1', 'target', 'Au commencement', NULL, 'ev-3', 3, 'ln-0'),
           ('p1', 'pf-1', 'c1', 'target', 'En el principio', NULL, 'ev-4', 4, 'ln-1'),
           ('p1', 'pf-1', 'c2', 'target', 'Segundo parrafo', NULL, 'ev-5', 5, 'ln-1')`,
      )
      .run()

    // Owner previews org-doc in p1 -> receives Lane 0 translation for c1 and empty translation for c2.
    const p1Res = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/org-doc/projects/p1/export-preview`,
      { headers: authHeader(await jwtFor("direct_above")) },
      env,
    )
    expect(p1Res.status).toBe(200)
    const p1Body = (await p1Res.json()) as OrgFileExportPreviewPayload
    expect(p1Body.linked).toBe(true)
    expect(p1Body.targetLanguage).toBe("fr")
    expect(p1Body.laneName).toBe("French Primary")
    expect(p1Body.totalCount).toBe(2)
    expect(p1Body.translatedCount).toBe(1)
    expect(p1Body.cells.map((c) => [c.id, c.translated])).toEqual([
      ["c1", "Au commencement"],
      ["c2", ""],
    ])

    // Behind the lane read wall a Project Lead gets only a lane they are granted.
    await db.prepare("UPDATE project_members SET role_level = 500 WHERE project_id = 'p1' AND user_id = 7").run()
    const walledPreview = async (viewer: FixtureUser) => {
      const res = await app.request(
        `/api/v2/orgs/${FIXTURE_ORG_ID}/files/org-doc/projects/p1/export-preview`,
        { headers: authHeader(await jwtFor(viewer)) },
        Object.assign(Object.create(env), { LANE_READ_WALL: "1" }),
      )
      expect(res.status).toBe(200)
      return (await res.json()) as OrgFileExportPreviewPayload
    }
    const ungranted = await walledPreview("direct_above")
    expect(ungranted.cells.map((c) => c.translated)).toEqual(["", ""])
    expect(ungranted.cells.map((c) => c.source)).toEqual(["In the beginning", "Second paragraph"])
    expect([ungranted.targetLanguage, ungranted.laneName, ungranted.translatedCount]).toEqual([null, null, 0])
    await db
      .prepare("INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level) VALUES ('p1', 7, 'ln-1', 400)")
      .run()
    const granted = await walledPreview("direct_above")
    expect(granted.laneName).toBe("Spanish Secondary")
    expect(granted.cells.map((c) => c.translated)).toEqual(["En el principio", "Segundo parrafo"])
    expect((await walledPreview("maintainer")).laneName).toBe("French Primary")

    // Unlinked project p2 returns linked: false to owner.
    const p2OwnerRes = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/org-doc/projects/p2/export-preview`,
      { headers: authHeader(await jwtFor("owner")) },
      env,
    )
    expect(p2OwnerRes.status).toBe(200)
    const p2Body = (await p2OwnerRes.json()) as OrgFileExportPreviewPayload
    expect(p2Body.linked).toBe(false)
    expect(p2Body.cells).toEqual([])

    // Project Lead (`direct_above`) is blocked from p2 and from admins_only org-secret.
    const p2LeadRes = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/org-doc/projects/p2/export-preview`,
      { headers: authHeader(await jwtFor("direct_above")) },
      env,
    )
    expect(p2LeadRes.status).toBe(403)

    const secretLeadRes = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/org-secret/projects/p1/export-preview`,
      { headers: authHeader(await jwtFor("direct_above")) },
      env,
    )
    expect(secretLeadRes.status).toBe(403)
  })
  it("never serves an upload as the content type its uploader declared (OPS-68)", async () => {
    // The uploader controls the multipart part's own Content-Type, and it is
    // what `mime_type` stores. Before this fix the route put it straight back
    // on the wire beside `Content-Disposition: inline`, so a `.txt` labelled
    // `text/html` was stored XSS on the identity-worker origin for any member
    // who opened it. Reproduced against the pre-fix route; this is the guard.
    const form = new FormData()
    form.set(
      "file",
      new File(["<script>alert(document.domain)</script>"], "notes.txt", {
        type: "text/html",
      }),
    )
    const up = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/upload`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await jwtFor("owner")}` },
        body: form,
      },
      env,
    )
    expect(up.status).toBe(201)
    const node = ((await up.json()) as { node: OrgFileNodeDto }).node

    const res = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/files/${node.id}/content`,
      { headers: authHeader(await jwtFor("owner")) },
      env,
    )
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream")
    expect(res.headers.get("Content-Disposition")).toBe(
      "attachment; filename*=UTF-8''notes.txt",
    )
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff")
    // The bytes themselves are untouched — the SPA still reads the file.
    expect(await res.text()).toBe("<script>alert(document.domain)</script>")
  })
})
