// AQU-2930: the document preview reads the stored original through
// `…/files/:fileId/preview-source`, which is gated on READ ACCESS to the file
// in the requested lane (preview-access.ts) — not on the org's export floor.
//
// Before this, the preview fetched `…/source` and inherited the export floor
// (default MAINTAINER 600), so a Project Lead (500) or a translator opening the
// Preview panel was told their role could not export and saw nothing.
//
// What these tests pin:
//   - every member who can open the project can read the preview bytes, at the
//     default export floor and at a raised one;
//   - `…/source` keeps the export floor exactly as it was;
//   - the lane read wall (AQU-730) and the token's file scopes (AQU-553) still
//     refuse a lane or a file outside the caller's scope;
//   - `?inject=1`, the export path's server-side injection, is refused here.
import { describe, it, expect } from "vitest"
import { sign } from "hono/jwt"
import { handleExportSourceRequest, type ExportRouteEnv } from "../events/export-route"

const SECRET = "preview-tests-secret"

const DOCX_BYTES = "preview-docx-bytes"
const USFM_TEXT = "\\id GEN\n\\c 1\n\\v 1 In the beginning\n"

function makeStubBucket(): R2Bucket {
  return {
    async get() {
      return null
    },
  } as unknown as R2Bucket
}

/**
 * Routes on SQL text, like the stub in export-route.test.ts — immune to a new
 * query being added. `lanes` seeds the read wall's target-lane lookup.
 */
function makeStubDb(
  options: {
    orgSettings?: string
    blob?: { format: string; raw_source: string | null; r2_key?: string | null } | null
    lanes?: { id: string; name: string | null; legacy_tag: string | null }[]
  } = {},
): ExportRouteEnv["AQUILLA_PG"] {
  const { orgSettings, blob = null, lanes = [{ id: "lane-default", name: null, legacy_tag: "" }] } = options
  return {
    prepare: (sql: string) => {
      const row =
        sql.includes("FROM projects") ? { org_id: 1 }
        : sql.includes("FROM org_settings") ? (orgSettings != null ? { settings: orgSettings } : null)
        : sql.includes("FROM file_source_blobs") ? blob
        : sql.includes("FROM files") ? { name: "test.docx" }
        : null
      const results = sql.includes("FROM lanes") ? lanes : []
      return {
        bind: () => ({
          first: async () => row,
          all: async () => ({ results }),
        }),
      }
    },
  } as unknown as ExportRouteEnv["AQUILLA_PG"]
}

async function makeToken(
  role: number,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    userId: 1,
    projectId: "p1",
    fileId: "f1",
    role,
    aud: "sync",
    iat: now,
    exp: now + 900,
    ...extra,
  }
  return sign(claims as unknown as Record<string, unknown>, SECRET, "HS256")
}

function req(
  path: "source" | "preview-source",
  token: string,
  query: Record<string, string> = {},
  fileId = "f1",
): Request {
  const qs = new URLSearchParams(query).toString()
  return new Request(
    `https://w/api/v1/projects/p1/files/${fileId}/${path}${qs ? `?${qs}` : ""}`,
    { headers: { Authorization: `Bearer ${token}` } },
  )
}

function docxEnv(options: Parameters<typeof makeStubDb>[0] = {}): ExportRouteEnv {
  return {
    SYNC_SECRET_KEY: SECRET,
    AQUILLA_PG: makeStubDb({ blob: { format: "docx", raw_source: btoa(DOCX_BYTES) }, ...options }),
    SNAPSHOTS: makeStubBucket(),
  }
}

describe("preview-source is not gated on the export floor (AQU-2930)", () => {
  // The roles named on the ticket: everyone who can open the file.
  for (const [name, role] of [["viewer", 100], ["commenter", 200], ["contributor", 400], ["project lead", 500]] as const) {
    it(`serves a ${name} (${role}) the preview bytes at the default export floor`, async () => {
      const res = await handleExportSourceRequest(req("preview-source", await makeToken(role)), docxEnv())
      expect(res?.status).toBe(200)
      expect(res?.headers.get("X-Export-Mode")).toBe("raw-sidecar")
      expect(await res!.text()).toBe(DOCX_BYTES)
    })
  }

  it("still refuses the same project lead on the export path", async () => {
    const res = await handleExportSourceRequest(req("source", await makeToken(500)), docxEnv())
    expect(res?.status).toBe(403)
    expect(await res!.text()).toContain("required to export")
  })

  it("serves the preview even when the org RAISES the export floor to owner (700)", async () => {
    const env = docxEnv({ orgSettings: JSON.stringify({ exportMinRole: 700 }) })
    expect((await handleExportSourceRequest(req("preview-source", await makeToken(500)), env))?.status).toBe(200)
    // The export path keeps honoring that raised floor for a maintainer.
    expect((await handleExportSourceRequest(req("source", await makeToken(600)), env))?.status).toBe(403)
  })

  it("serves the Bible-book preview's ?mode=raw read of a USFM original", async () => {
    const env: ExportRouteEnv = {
      SYNC_SECRET_KEY: SECRET,
      AQUILLA_PG: makeStubDb({ blob: { format: "usfm", raw_source: USFM_TEXT } }),
      SNAPSHOTS: makeStubBucket(),
    }
    const res = await handleExportSourceRequest(req("preview-source", await makeToken(500), { mode: "raw" }), env)
    expect(res?.status).toBe(200)
    expect(res?.headers.get("X-Export-Mode")).toBe("raw-original")
    expect(await res!.text()).toBe(USFM_TEXT)
  })

  it("still 401s an unauthenticated preview request", async () => {
    const res = await handleExportSourceRequest(
      new Request("https://w/api/v1/projects/p1/files/f1/preview-source"),
      docxEnv(),
    )
    expect(res?.status).toBe(401)
  })

  it("refuses ?inject=1 on the preview path — injection is the export path's", async () => {
    const res = await handleExportSourceRequest(
      req("preview-source", await makeToken(500), { inject: "1" }),
      docxEnv(),
    )
    expect(res?.status).toBe(400)
  })

  it("leaves a URL that is neither path unmatched, so the dispatcher chains on", async () => {
    const token = await makeToken(600)
    const res = await handleExportSourceRequest(
      new Request("https://w/api/v1/projects/p1/files/f1/sourced", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      docxEnv(),
    )
    expect(res).toBeNull()
  })
})

describe("preview-source keeps the read walls (AQU-2930)", () => {
  const LANES = [
    { id: "lane-es", name: "Spanish", legacy_tag: "es" },
    { id: "lane-pt", name: "Portuguese", legacy_tag: "pt" },
  ]

  it("refuses a lane the caller holds no grant for, while the wall is on", async () => {
    const env: ExportRouteEnv = { ...docxEnv({ lanes: LANES }), LANE_READ_WALL: "1" }
    const token = await makeToken(500, { laneGrants: [{ lane: "lane-es", level: 100 }] })
    const res = await handleExportSourceRequest(req("preview-source", token, { lane: "pt" }), env)
    expect(res?.status).toBe(403)
    expect(await res!.text()).toBe("lane not readable")
  })

  it("serves the lane the caller IS granted", async () => {
    const env: ExportRouteEnv = { ...docxEnv({ lanes: LANES }), LANE_READ_WALL: "1" }
    const token = await makeToken(500, { laneGrants: [{ lane: "lane-es", level: 100 }] })
    const res = await handleExportSourceRequest(req("preview-source", token, { lane: "es" }), env)
    expect(res?.status).toBe(200)
  })

  it("applies the wall to ?mode=raw too — the export path does not", async () => {
    const env: ExportRouteEnv = { ...docxEnv({ lanes: LANES }), LANE_READ_WALL: "1" }
    const token = await makeToken(500, { laneGrants: [{ lane: "lane-es", level: 100 }] })
    const res = await handleExportSourceRequest(
      req("preview-source", token, { lane: "pt", mode: "raw" }),
      env,
    )
    expect(res?.status).toBe(403)
  })

  it("refuses a file outside the caller's file scopes", async () => {
    const token = await makeToken(500, { scopes: [{ kind: "file", value: "f2" }] })
    const res = await handleExportSourceRequest(req("preview-source", token), docxEnv())
    expect(res?.status).toBe(403)
    expect(await res!.text()).toContain("not in scope")
  })

  it("serves a file the caller IS scoped to", async () => {
    const token = await makeToken(500, { scopes: [{ kind: "file", value: "f1" }] })
    const res = await handleExportSourceRequest(req("preview-source", token), docxEnv())
    expect(res?.status).toBe(200)
  })

  it("scopes limit a maintainer too — a scope is a limit whoever holds it", async () => {
    const token = await makeToken(600, { scopes: [{ kind: "file", value: "f2" }] })
    const res = await handleExportSourceRequest(req("preview-source", token), docxEnv())
    expect(res?.status).toBe(403)
  })

  it("ignores lane scopes that name no file — an unscoped member is unaffected", async () => {
    const token = await makeToken(400, { scopes: [{ kind: "lane", value: "lane-es" }] })
    const res = await handleExportSourceRequest(req("preview-source", token), docxEnv())
    expect(res?.status).toBe(200)
  })
})
