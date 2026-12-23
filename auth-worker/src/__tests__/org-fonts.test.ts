import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import type { OrgFontDto, OrgFontsPayload } from "../../../shared/org-fonts"
import { makeFontBytes } from "../../../shared/org-fonts-fixture"
import app from "../index"
import { FIXTURE_ORG_ID, PERSONAL_ORG_ID, seedAccessFixture, type FixtureUser } from "./helpers/access-fixture"
import { authHeader, jwtFor } from "./helpers/db"

const MINION = makeFontBytes({ family: "Minion Pro", style: "Regular", postScriptName: "MinionPro-Regular" })

async function call(viewer: FixtureUser, method: string, path: string, body?: Uint8Array, orgId = FIXTURE_ORG_ID) {
  return app.request(
    `/api/v2/orgs/${orgId}/fonts${path}`,
    {
      method,
      headers: {
        ...authHeader(await jwtFor(viewer)),
        ...(body ? { "Content-Type": "application/octet-stream" } : {}),
      },
      body,
    },
    env,
  )
}

async function list(viewer: FixtureUser, query = "", orgId = FIXTURE_ORG_ID) {
  const res = await call(viewer, "GET", query, undefined, orgId)
  return { status: res.status, body: (await res.json()) as OrgFontsPayload & { error?: string } }
}

async function upload(viewer: FixtureUser, bytes: Uint8Array) {
  const res = await call(viewer, "POST", "", bytes)
  return {
    status: res.status,
    body: (await res.json()) as { font: OrgFontDto; replaced: boolean; error?: string; reason?: string },
  }
}

beforeEach(async () => {
  await seedAccessFixture()
})

describe("auth-worker /api/v2/orgs/:orgId/fonts", () => {
  it("lets a Maintainer upload, replace and delete a face, and serves the bytes it was given", async () => {
    const first = await upload("maintainer", MINION)
    expect(first.status).toBe(201)
    expect(first.body.font).toMatchObject({
      postScriptName: "MinionPro-Regular",
      family: "Minion Pro",
      style: "Regular",
      byteSize: MINION.byteLength,
    })
    const { id } = first.body.font

    // The same file again changes nothing; a new file for the same face takes its place.
    const again = await upload("owner", MINION)
    expect(again.status).toBe(200)
    expect(again.body).toMatchObject({ replaced: false, font: { id } })
    const revised = makeFontBytes({ family: "Minion Pro", style: "Regular", postScriptName: "minionpro-regular", typographicFamily: "Minion Pro" })
    const replaced = await upload("owner", revised)
    expect(replaced.status).toBe(200)
    expect(replaced.body).toMatchObject({ replaced: true, font: { id, byteSize: revised.byteLength } })

    const listed = await list("owner")
    expect(listed.body.canManage).toBe(true)
    expect(listed.body.fonts.map((font) => font.id)).toEqual([id])

    const file = await call("team_only", "GET", `/${id}/file`)
    expect(file.status).toBe(200)
    expect(file.headers.get("Cache-Control")).toBe("private, no-cache")
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(revised)
    const etag = file.headers.get("ETag") as string
    const unchanged = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/fonts/${id}/file`,
      { headers: { ...authHeader(await jwtFor("team_only")), "If-None-Match": etag } },
      env,
    )
    expect(unchanged.status).toBe(304)

    expect((await call("maintainer", "DELETE", `/${id}`)).status).toBe(200)
    expect((await list("owner")).body.fonts).toEqual([])
    expect((await call("owner", "GET", `/${id}/file`)).status).toBe(404)
  })

  it("reads for org members and a project's own members, writes for Maintainers only, and refuses everyone else", async () => {
    const { body } = await upload("owner", MINION)
    const id = body.font.id

    // `external` has no org row, only a direct role on p2; `personal` belongs to another organization.
    const readers: [FixtureUser, string, number, boolean][] = [
      ["owner", "", 200, true],
      ["maintainer", "", 200, true],
      ["org_lead", "", 200, false],
      ["tim", "", 200, false],
      ["external", "?projectId=p2", 200, false],
      ["external", "", 403, false],
      ["external", "?projectId=p1", 403, false],
      ["external", "?projectId=p_personal", 403, false],
      ["personal", "", 403, false],
      ["personal", "?projectId=p_personal", 403, false],
    ]
    for (const [viewer, query, status, canManage] of readers) {
      const listed = await list(viewer, query)
      expect(listed.status, `${viewer} list ${query}`).toBe(status)
      if (status === 200) expect(listed.body.canManage, `${viewer} manages`).toBe(canManage)
      expect((await call(viewer, "GET", `/${id}/file${query}`)).status, `${viewer} file ${query}`).toBe(status)
    }

    // A face of this organization is not reachable through another one's path.
    expect((await call("personal", "GET", `/${id}/file`, undefined, PERSONAL_ORG_ID)).status).toBe(404)

    for (const viewer of ["org_lead", "org_contrib", "team_only", "external", "personal"] as const) {
      const other = makeFontBytes({ family: "Other", style: "Bold", postScriptName: `Other-${viewer}` })
      expect((await upload(viewer, other)).status, `${viewer} upload`).toBe(403)
      expect((await call(viewer, "DELETE", `/${id}`)).status, `${viewer} delete`).toBe(403)
    }
    expect((await list("owner")).body.fonts.map((font) => font.id)).toEqual([id])
  })

  it("refuses what is not a single font file", async () => {
    const notFont = await upload("owner", new TextEncoder().encode("MZ this is not a font"))
    expect(notFont.status).toBe(415)
    expect(notFont.body).toMatchObject({ error: "unsupported_font", reason: "unreadable" })
    expect((await upload("owner", new Uint8Array(0))).status).toBe(400)

    const oversize = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/fonts`,
      {
        method: "POST",
        headers: { ...authHeader(await jwtFor("owner")), "Content-Length": String(64 * 1024 * 1024) },
        body: MINION,
      },
      env,
    )
    expect(oversize.status).toBe(413)
    expect((await list("owner")).body.fonts).toEqual([])
  })
})
