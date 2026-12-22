// An organization's own image (q307): who may set and remove it, what it
// accepts, and that the public GET serves only the current picture.
import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import app from "../index"
import { MAX_ORG_IMAGE_BYTES, sniffImageExt } from "../routes/org-image"
import { FIXTURE_ORG_ID, PERSONAL_ORG_ID, seedAccessFixture, type FixtureUser } from "./helpers/access-fixture"
import { authHeader, jwtFor, seedUser } from "./helpers/db"

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46])
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 8, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38])
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

async function upload(viewer: FixtureUser | string, bytes: Uint8Array, opts: { orgId?: number; type?: string; name?: string } = {}) {
  const form = new FormData()
  form.set("file", new File([bytes], opts.name ?? "logo.png", { type: opts.type ?? "image/png" }))
  return app.request(
    `/api/v2/orgs/${opts.orgId ?? FIXTURE_ORG_ID}/image`,
    { method: "PUT", headers: { Authorization: `Bearer ${await jwtFor(viewer)}` }, body: form },
    env,
  )
}

async function remove(viewer: FixtureUser | string, orgId = FIXTURE_ORG_ID) {
  return app.request(`/api/v2/orgs/${orgId}/image`, { method: "DELETE", headers: authHeader(await jwtFor(viewer)) }, env)
}

async function listedImage(viewer: FixtureUser, orgId = FIXTURE_ORG_ID) {
  const res = await app.request("/api/v2/orgs", { headers: authHeader(await jwtFor(viewer)) }, env)
  const body = (await res.json()) as { orgs: { id: number; imageUrl?: string | null }[] }
  return body.orgs.find((o) => Number(o.id) === orgId)?.imageUrl
}

beforeEach(async () => {
  await seedAccessFixture()
})

describe("sniffImageExt", () => {
  it("knows PNG, JPEG and WebP by their first bytes, and nothing else", () => {
    expect(sniffImageExt(PNG)).toBe("png")
    expect(sniffImageExt(JPEG)).toBe("jpg")
    expect(sniffImageExt(WEBP)).toBe("webp")
    expect(sniffImageExt(SVG)).toBeNull()
    expect(sniffImageExt(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBeNull() // GIF
    expect(sniffImageExt(new Uint8Array())).toBeNull()
  })
})

describe("PUT /api/v2/orgs/:orgId/image", () => {
  it("an Owner sets it; the org list, the org and the public GET all carry it", async () => {
    expect(await listedImage("owner")).toBeNull()

    const res = await upload("owner", PNG)
    expect(res.status).toBe(200)
    const { imageUrl } = (await res.json()) as { imageUrl: string }
    expect(imageUrl).toMatch(new RegExp(`^/api/v2/orgs/${FIXTURE_ORG_ID}/image/[0-9a-f-]{36}\\.png$`))

    expect(await listedImage("owner")).toBe(imageUrl)
    // Everyone in the org sees it, not only the people who can change it.
    expect(await listedImage("org_contrib")).toBe(imageUrl)
    const one = await app.request(`/api/v2/orgs/${FIXTURE_ORG_ID}`, { headers: authHeader(await jwtFor("org_contrib")) }, env)
    expect(((await one.json()) as { imageUrl: string }).imageUrl).toBe(imageUrl)

    // No sign-in: an <img> sends no Authorization header.
    const img = await app.request(imageUrl, {}, env)
    expect(img.status).toBe(200)
    expect(img.headers.get("Content-Type")).toBe("image/png")
    expect(img.headers.get("Cache-Control")).toContain("immutable")
    expect(img.headers.get("X-Content-Type-Options")).toBe("nosniff")
    expect(new Uint8Array(await img.arrayBuffer())).toEqual(PNG)
  })

  it("an Admin (maintainer) may set it; Project leads, Contributors and outsiders may not", async () => {
    expect((await upload("maintainer", JPEG)).status).toBe(200)
    for (const who of ["org_lead", "org_contrib", "external"] as const) {
      expect((await upload(who, PNG)).status, who).toBe(403)
      expect((await remove(who)).status, who).toBe(403)
    }
  })

  it("a platform operator without an elevated session may not change someone else's org", async () => {
    await seedUser(99, "root") // root@example.com, the test allowlist's admin
    env.ADMIN_REQUIRE_ELEVATION = "true"
    try {
      expect((await upload("root", PNG)).status).toBe(403)
      expect((await remove("root")).status).toBe(403)
    } finally {
      env.ADMIN_REQUIRE_ELEVATION = undefined
    }
  })

  it("the owner of a personal workspace may set its image", async () => {
    expect((await upload("personal", WEBP, { orgId: PERSONAL_ORG_ID })).status).toBe(200)
    expect(await listedImage("personal", PERSONAL_ORG_ID)).toMatch(/\.webp$/)
  })

  it("goes by the file's bytes, not its name or declared type", async () => {
    const svg = await upload("owner", SVG, { type: "image/png", name: "logo.png" })
    expect(svg.status).toBe(415)
    const named = await upload("owner", JPEG, { type: "application/octet-stream", name: "logo.bin" })
    expect(named.status).toBe(200)
    expect(((await named.json()) as { imageUrl: string }).imageUrl).toMatch(/\.jpg$/)
  })

  it("refuses an empty file, a missing file and one over the size cap", async () => {
    expect((await upload("owner", new Uint8Array())).status).toBe(400)
    const noFile = await app.request(
      `/api/v2/orgs/${FIXTURE_ORG_ID}/image`,
      { method: "PUT", headers: { Authorization: `Bearer ${await jwtFor("owner")}` }, body: new FormData() },
      env,
    )
    expect(noFile.status).toBe(400)
    const big = new Uint8Array(MAX_ORG_IMAGE_BYTES + 1)
    big.set(PNG)
    expect((await upload("owner", big)).status).toBe(413)
  })

  it("a new upload replaces the old one, whose URL stops loading", async () => {
    const first = ((await (await upload("owner", PNG)).json()) as { imageUrl: string }).imageUrl
    const second = ((await (await upload("owner", WEBP)).json()) as { imageUrl: string }).imageUrl
    expect(second).not.toBe(first)
    expect((await app.request(first, {}, env)).status).toBe(404)
    expect((await app.request(second, {}, env)).status).toBe(200)
  })

  it("answers 403 for an org that does not exist, as for one that is not yours", async () => {
    expect((await upload("owner", PNG, { orgId: 999 })).status).toBe(403)
    expect((await remove("owner", 999)).status).toBe(403)
  })

  it("works through the /identity prefix the deployed worker is routed under", async () => {
    // The prefix strip re-dispatches with the request's ExecutionContext.
    const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext
    const form = new FormData()
    form.set("file", new File([PNG], "logo.png", { type: "image/png" }))
    const res = await app.request(
      `/identity/api/v2/orgs/${FIXTURE_ORG_ID}/image`,
      { method: "PUT", headers: { Authorization: `Bearer ${await jwtFor("owner")}` }, body: form },
      env,
      ctx,
    )
    expect(res.status).toBe(200)
    const { imageUrl } = (await res.json()) as { imageUrl: string }
    expect((await app.request(`/identity${imageUrl}`, {}, env, ctx)).status).toBe(200)
  })
})

describe("DELETE /api/v2/orgs/:orgId/image", () => {
  it("goes back to initials: the list says null and the old URL stops loading", async () => {
    const url = ((await (await upload("owner", PNG)).json()) as { imageUrl: string }).imageUrl
    const res = await remove("maintainer")
    expect(res.status).toBe(200)
    expect(await listedImage("owner")).toBeNull()
    expect((await app.request(url, {}, env)).status).toBe(404)
    // Removing when there is none is fine.
    expect((await remove("owner")).status).toBe(200)
  })
})

describe("the org's other reads and its deletion", () => {
  it("GET /orgs/me carries the personal workspace's image", async () => {
    const url = ((await (await upload("personal", PNG, { orgId: PERSONAL_ORG_ID })).json()) as { imageUrl: string }).imageUrl
    const me = await app.request("/api/v2/orgs/me", { headers: authHeader(await jwtFor("personal")) }, env)
    expect(((await me.json()) as { imageUrl: string | null }).imageUrl).toBe(url)
  })

  it("deleting an org deletes its picture from storage", async () => {
    const orgId = 50 // no projects, so it can be deleted
    await env.AQUILLA_PG.prepare("INSERT INTO organizations (id, name, owner_user_id, billing_scope) VALUES (?, 'Short-lived', 1, 'team')").bind(orgId).run()
    await env.AQUILLA_PG.prepare("INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES (?, 1, 700, 1)").bind(orgId).run()
    const url = ((await (await upload("owner", PNG, { orgId })).json()) as { imageUrl: string }).imageUrl
    const key = url.slice(url.lastIndexOf("/") + 1)
    expect(await env.SNAPSHOTS!.get(`org-images/${orgId}/${key}`)).not.toBeNull()
    const del = await app.request(`/api/v2/orgs/${orgId}`, { method: "DELETE", headers: authHeader(await jwtFor("owner")) }, env)
    expect(del.status).toBe(200)
    expect(await env.SNAPSHOTS!.get(`org-images/${orgId}/${key}`)).toBeNull()
  })

  it("a replaced picture's object is deleted from storage", async () => {
    const first = ((await (await upload("owner", PNG)).json()) as { imageUrl: string }).imageUrl
    await upload("owner", JPEG)
    const key = first.slice(first.lastIndexOf("/") + 1)
    expect(await env.SNAPSHOTS!.get(`org-images/${FIXTURE_ORG_ID}/${key}`)).toBeNull()
  })
})

describe("GET /api/v2/orgs/:orgId/image/:key", () => {
  it("answers 404 for a made-up key, another org's key, or a malformed one", async () => {
    const url = ((await (await upload("owner", PNG)).json()) as { imageUrl: string }).imageUrl
    const key = url.slice(url.lastIndexOf("/") + 1)
    expect((await app.request(`/api/v2/orgs/${FIXTURE_ORG_ID}/image/00000000-0000-4000-8000-000000000000.png`, {}, env)).status).toBe(404)
    expect((await app.request(`/api/v2/orgs/${PERSONAL_ORG_ID}/image/${key}`, {}, env)).status).toBe(404)
    expect((await app.request(`/api/v2/orgs/${FIXTURE_ORG_ID}/image/..%2F..%2Fsecret`, {}, env)).status).toBe(404)
  })
})
