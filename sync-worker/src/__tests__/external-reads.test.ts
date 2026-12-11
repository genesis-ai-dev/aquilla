// Tests for the external read surface (AGENT-API §4 read tier — AQU-533 W1-C).
//
// Credentials are seeded through the real `api_credentials` table (migration
// 0054, db/postgres/schema.sql) and minted via the shared db/shared/api-credentials
// module — no more ad-hoc CREATE TABLE / hand-hashed tokens.

import { describe, it, expect, beforeEach } from "vitest"
import { handleExternalReadRequest } from "../external/read-routes"
import { mintApiToken } from "../../../db/shared/api-credentials"
import { makeTestDb, type TestDb } from "./helpers/pg-test-db"
import { bumpRateLimit, userRateLimitIdentifier } from "../../../db/shared/rate-limit"
import { TEXT_CHECK_IDS } from "../../../db/shared/builtin-checks"

const SECRET = "test-secret"
const CRED_1 = "00000000-0000-0000-0000-000000000001"

interface SeedCredentialOpts {
  id: string
  userId: number
  orgId?: number | null
  projectId?: string | null
  revoked?: boolean
  expired?: boolean
}

/** Mint a real `aqk_` token and persist its hash — returns the plaintext token
 *  to use as the test's bearer credential. */
async function seedCredential(testDb: TestDb, opts: SeedCredentialOpts): Promise<string> {
  const { token, tokenHash, tokenPrefix } = await mintApiToken()
  await testDb.pg.query(
    `INSERT INTO api_credentials (id, user_id, name, token_prefix, token_hash, mode, org_id, project_id, revoked_at, expires_at)
     VALUES ($1, $2, 'test', $3, $4, 'act', $5, $6, $7, $8)`,
    [
      opts.id,
      String(opts.userId),
      tokenPrefix,
      tokenHash,
      opts.orgId != null ? String(opts.orgId) : null,
      opts.projectId ?? null,
      opts.revoked ? new Date().toISOString() : null,
      opts.expired ? new Date(Date.now() - 60_000).toISOString() : null,
    ],
  )
  return token
}

function env(testDb: TestDb) {
  return { AQUILLA_PG: testDb.db, SYNC_SECRET_KEY: SECRET }
}

function req(path: string, token?: string): Request {
  const headers: Record<string, string> = {}
  if (token !== undefined) headers["Authorization"] = `Bearer ${token}`
  return new Request(`https://worker${path}`, { headers })
}

async function seedProjectAndCells(testDb: TestDb) {
  await testDb.pg.query(
    `INSERT INTO users (id, username, email, password_hash) VALUES (1, 'owner', 'owner@x.com', 'h')`,
  )
  await testDb.pg.query(
    `INSERT INTO users (id, username, email, password_hash) VALUES (2, 'member', 'member@x.com', 'h')`,
  )
  await testDb.pg.query(
    `INSERT INTO organizations (id, name, owner_user_id) VALUES (10, 'Org A', 1)`,
  )
  await testDb.pg.query(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES ('proj-a', 'Project A', 10, 1)`,
  )
  await testDb.pg.query(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES ('proj-b', 'Project B', 11, 1)`,
  )
  await testDb.pg.query(
    `INSERT INTO project_members (project_id, user_id, role_level) VALUES ('proj-a', 2, 400)`,
  )
  await testDb.pg.query(
    `INSERT INTO files (id, project_id, name, event_id) VALUES ('file-x', 'proj-a', 'Genesis', 'evt-file-1')`,
  )
  await testDb.pg.query(
    `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, word_count)
     VALUES ('proj-a', 'file-x', 'cell-1', 'source', 'In the beginning', 'evt-1', 1000, 3)`,
  )
  await testDb.pg.query(
    `INSERT INTO lanes (id, project_id, role, legacy_tag, position)
     VALUES ('deflane1', 'proj-a', 'target', '', 1)`,
  )
  await testDb.pg.query(
    `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, word_count)
     VALUES ('proj-a', 'file-x', 'cell-1', 'target', 'Au commencement', 'evt-2', 2000, 2)`,
  )
  await testDb.pg.query(
    `INSERT INTO events (id, schema_version, project_id, file_id, cell_id, kind, author, payload, client_ts, server_ts, parent_id, server_seq)
     VALUES ('evt-1', 1, 'proj-a', 'file-x', 'cell-1', 'source.cell.create', 'importer', '{"value":"In the beginning"}', 100, 100, NULL, 1)`,
  )
  await testDb.pg.query(
    `INSERT INTO events (id, schema_version, project_id, file_id, cell_id, kind, author, payload, client_ts, server_ts, parent_id, server_seq)
     VALUES ('evt-2', 1, 'proj-a', 'file-x', 'cell-1', 'target.cell.create', 'alice', '{"value":"Au commencement"}', 200, 200, NULL, 2)`,
  )
}

describe("external read surface", () => {
  let testDb: TestDb

  beforeEach(async () => {
    testDb = await makeTestDb()
    await seedProjectAndCells(testDb)
  })

  it("returns null for unrelated paths", async () => {
    const res = await handleExternalReadRequest(req("/admin/whatever"), env(testDb))
    expect(res).toBeNull()
  })

  // AQU-1176: the settings read that makes PatchSettings' ifMatchVersion
  // usable — without it an agent had to guess the version and blind-overwrite
  // settings it had never seen.
  describe("project settings", () => {
    async function seedSettings(settings: Record<string, unknown>, version: number) {
      await testDb.pg.query(
        `INSERT INTO project_settings (project_id, settings, version, updated_by, updated_at)
         VALUES ('proj-a', $1, $2, 1, '2026-01-01T00:00:00.000Z')`,
        [JSON.stringify(settings), version],
      )
    }

    it("returns the settings blob alongside its live version", async () => {
      await seedSettings({ targetLanguage: "fr", targetLanes: ["fr", "es"] }, 7)
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/settings", token),
        env(testDb),
      )
      expect(res!.status).toBe(200)
      const body = (await res!.json()) as {
        projectId: string
        settings: Record<string, unknown>
        version: number
        updatedAt: string | null
      }
      expect(body.projectId).toBe("proj-a")
      expect(body.version).toBe(7)
      expect(body.settings.targetLanguage).toBe("fr")
      expect(body.settings.targetLanes).toEqual(["fr", "es"])
      expect(body.updatedAt).not.toBeNull()
    })

    it("cuts the lane registry to the caller's grants when the wall is on", async () => {
      await seedSettings({ targetLanguage: "fr", targetLanes: ["fr", "es"], archivedLanes: ["fr"] }, 4)
      await testDb.pg.query(
        `INSERT INTO lanes (id, project_id, role, name, legacy_tag) VALUES
          ('frlane01', 'proj-a', 'target', 'French', 'fr'),
          ('eslane01', 'proj-a', 'target', 'Spanish', 'es')`,
      )
      await testDb.pg.query(
        `INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level)
         VALUES ('proj-a', 2, 'eslane01', 400)`,
      )
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const walled = { ...env(testDb), LANE_READ_WALL: "1" }
      const settingsRes = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/settings", token),
        walled,
      )
      const settings = (await settingsRes!.json()) as { settings: Record<string, unknown>; version: number }
      expect(settings.version).toBe(4)
      expect(settings.settings.targetLanes).toEqual(["es"])
      expect(settings.settings.archivedLanes).toEqual([])
      expect(settings.settings.targetLanguage).toBe("")

      const detailRes = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a", token),
        walled,
      )
      const detail = (await detailRes!.json()) as { settings: Record<string, unknown> }
      expect(detail.settings.targetLanes).toEqual(["es"])
    })

    // AQU-2192: `settings` holds only overrides, so the checks in force ride beside it.
    describe("effective built-in checks", () => {
      type CheckRow = { id: string; name: string; enabled: boolean; severity: string; overridden: boolean }
      let token: string | undefined
      beforeEach(() => {
        token = undefined
      })
      async function readChecks(walled = false) {
        token ??= await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
        const res = await handleExternalReadRequest(
          req("/api/v1/external/projects/proj-a/settings", token),
          walled ? { ...env(testDb), LANE_READ_WALL: "1" } : env(testDb),
        )
        return (await res!.json()) as {
          settings: Record<string, unknown>
          builtinChecks: CheckRow[]
          builtinChecksByLane: Record<string, CheckRow[]>
        }
      }
      const byId = (rows: CheckRow[], id: string) => rows.find((row) => row.id === id)!

      it("lists the defaults for a project that never stored an override, without Bible checks", async () => {
        await seedSettings({ targetLanguage: "fr" }, 1)
        const body = await readChecks()
        // Counted off the shared table, so adding a text check does not also
        // edit this assertion.
        expect(body.builtinChecks).toHaveLength(TEXT_CHECK_IDS.length)
        expect(byId(body.builtinChecks, "usfm-structure")).toEqual({
          id: "usfm-structure", name: "USFM markers", enabled: true, severity: "major", overridden: false,
        })
        expect(byId(body.builtinChecks, "length-ratio")).toMatchObject({ enabled: false, overridden: false })
        expect(body.builtinChecks.some((row) => row.id.startsWith("bkp:"))).toBe(false)
        expect(body.builtinChecksByLane).toEqual({})
        // The raw blob stays raw: PatchSettings patches against it.
        expect(body.settings).toEqual({ targetLanguage: "fr" })
      })

      it("lays the project override over the defaults, and a lane entry over that per check", async () => {
        await seedSettings(
          {
            algorithmicChecks: {
              "usfm-structure": { enabled: false },
              "footnote-quote-mismatch": { enabled: false, severity: "major" },
            },
            algorithmicChecksByLane: { es: { "usfm-structure": { enabled: true, severity: "minor" } } },
          },
          2,
        )
        const body = await readChecks()
        expect(byId(body.builtinChecks, "usfm-structure")).toMatchObject({ enabled: false, severity: "major", overridden: true })
        expect(byId(body.builtinChecks, "footnote-quote-mismatch")).toMatchObject({ enabled: false, severity: "major", overridden: true })
        expect(Object.keys(body.builtinChecksByLane)).toEqual(["es"])
        const es = body.builtinChecksByLane.es
        expect(byId(es, "usfm-structure")).toMatchObject({ enabled: true, severity: "minor", overridden: true })
        // Not named in the lane: falls through to the project-wide entry.
        expect(byId(es, "footnote-quote-mismatch")).toMatchObject({ enabled: false, overridden: true })
      })

      it("lists Bible data checks only while the Bible data checks enrichment is on", async () => {
        await seedSettings({ bibleResourcesEnabled: true }, 1)
        expect((await readChecks()).builtinChecks.some((row) => row.id === "bkp:V1")).toBe(true)

        await testDb.pg.query(`UPDATE project_settings SET settings = $1 WHERE project_id = 'proj-a'`, [
          JSON.stringify({ bibleResourcesEnabled: true, bibleEnrichments: { checks: false } }),
        ])
        expect((await readChecks()).builtinChecks.some((row) => row.id.startsWith("bkp:"))).toBe(false)

        // Switch unset: derived from the project's Scripture files.
        await testDb.pg.query(`UPDATE project_settings SET settings = '{}' WHERE project_id = 'proj-a'`)
        expect((await readChecks()).builtinChecks.some((row) => row.id.startsWith("bkp:"))).toBe(false)
        await testDb.pg.query(`UPDATE files SET kind = 'usfm' WHERE id = 'file-x'`)
        expect((await readChecks()).builtinChecks.some((row) => row.id === "bkp:V1")).toBe(true)
      })

      it("leaves out lanes the caller has no grant for when the wall is on", async () => {
        await seedSettings(
          { algorithmicChecksByLane: { fr: { capitalization: { enabled: false } }, es: { capitalization: { enabled: false } } } },
          4,
        )
        await testDb.pg.query(
          `INSERT INTO lanes (id, project_id, role, name, legacy_tag) VALUES
            ('frlane01', 'proj-a', 'target', 'French', 'fr'),
            ('eslane01', 'proj-a', 'target', 'Spanish', 'es')`,
        )
        await testDb.pg.query(
          `INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level)
           VALUES ('proj-a', 2, 'eslane01', 400)`,
        )
        expect(Object.keys((await readChecks(true)).builtinChecksByLane)).toEqual(["es"])
        expect(Object.keys((await readChecks(false)).builtinChecksByLane).sort()).toEqual(["es", "fr"])
      })

      // AQU-2205: the RAW blob beside the resolved view. Both keys that carry a
      // lane tag — the per-lane check overrides and the lane-scoped rules —
      // used to pass the wall untouched, so a caller below Maintainer read
      // every lane's tag, its overrides, and its rule text.
      it("trims the raw blob's per-lane overrides and lane-scoped rules under the wall", async () => {
        const frRule = {
          id: "rule-fr", name: "French only", description: "", severity: "minor", source: "user",
          scope: "lane", lane: "fr", check: { type: "target-forbids", targetPattern: "oui" },
          enabled: true, createdAt: "2026-10-01T00:00:00.000Z",
        }
        const esRule = {
          ...frRule, id: "rule-es", name: "Spanish only", lane: "es",
          check: { type: "target-forbids", targetPattern: "claro" },
        }
        const projectRule = {
          id: "rule-all", name: "Everywhere", description: "", severity: "major", source: "user",
          scope: "project", check: { type: "target-forbids", targetPattern: "xx" },
          enabled: true, createdAt: "2026-10-01T00:00:00.000Z",
        }
        await seedSettings(
          {
            algorithmicChecksByLane: {
              fr: { capitalization: { enabled: false } },
              es: { capitalization: { enabled: false } },
            },
            rules: [projectRule, frRule, esRule],
          },
          5,
        )
        await testDb.pg.query(
          `INSERT INTO lanes (id, project_id, role, name, legacy_tag) VALUES
            ('frlane01', 'proj-a', 'target', 'French', 'fr'),
            ('eslane01', 'proj-a', 'target', 'Spanish', 'es')`,
        )
        await testDb.pg.query(
          `INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level)
           VALUES ('proj-a', 2, 'eslane01', 400)`,
        )

        const walled = await readChecks(true)
        expect(Object.keys(walled.settings.algorithmicChecksByLane as Record<string, unknown>)).toEqual(["es"])
        expect(walled.settings.rules).toEqual([projectRule, esRule])
        // The hidden lane's tag and its rule text are nowhere in the response.
        const json = JSON.stringify(walled)
        expect(json).not.toContain("rule-fr")
        expect(json).not.toContain("oui")
        // The version stays the live one, so PatchSettings' ifMatchVersion matches.
        expect((walled as unknown as { version: number }).version).toBe(5)

        // Wall off: the blob is whole, exactly as today.
        const open = await readChecks(false)
        expect(Object.keys(open.settings.algorithmicChecksByLane as Record<string, unknown>).sort()).toEqual(["es", "fr"])
        expect(open.settings.rules).toEqual([projectRule, frRule, esRule])
      })
    })

    it("a project with no settings row reads as {} at version 0", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/settings", token),
        env(testDb),
      )
      expect(res!.status).toBe(200)
      const body = (await res!.json()) as { settings: Record<string, unknown>; version: number }
      expect(body.settings).toEqual({})
      expect(body.version).toBe(0)
    })

    it("does not echo the last writer's user id (agent-facing surface)", async () => {
      await seedSettings({ targetLanguage: "fr" }, 3)
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/settings", token),
        env(testDb),
      )
      expect(Object.keys((await res!.json()) as object)).not.toContain("updatedBy")
    })

    it("a credential scoped to another project gets scope_denied", async () => {
      await seedSettings({ targetLanguage: "fr" }, 1)
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-b" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/settings", token),
        env(testDb),
      )
      expect(res!.status).toBe(403)
      expect(((await res!.json()) as { error: { code: string } }).error.code).toBe("scope_denied")
    })

    it("a non-member gets permission_denied", async () => {
      await seedSettings({ targetLanguage: "fr" }, 1)
      // user 3 has no project_members row on proj-a.
      await testDb.pg.query(
        `INSERT INTO users (id, username, email, password_hash) VALUES (3, 'stranger', 'stranger@x.com', 'h')`,
      )
      const token = await seedCredential(testDb, { id: CRED_1, userId: 3, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/settings", token),
        env(testDb),
      )
      expect(res!.status).toBe(403)
      expect(((await res!.json()) as { error: { code: string } }).error.code).toBe("permission_denied")
    })

    it("an unauthenticated read is rejected", async () => {
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/settings"),
        env(testDb),
      )
      expect(res!.status).toBe(401)
    })
  })

  describe("search", () => {
    it("scoped member credential can search cells", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/search?q=beginning", token),
        env(testDb),
      )
      expect(res).not.toBeNull()
      expect(res!.status).toBe(200)
      const body = (await res!.json()) as { data: unknown[]; nextCursor: string | null }
      expect(body.data.length).toBeGreaterThan(0)
      expect(body.nextCursor).toBeNull()
    })

    it("missing q is validation_failed", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/search", token),
        env(testDb),
      )
      const body = (await res!.json()) as { error: { code: string } }
      expect(res!.status).toBe(400)
      expect(body.error.code).toBe("validation_failed")
    })

    // Pen test, input validation (2026-12-02): the in-app route caps q at 500
    // characters; this one took any length, once per project on the
    // cross-project form.
    it("a q past 500 characters is validation_failed on both forms", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const long = "a".repeat(501)
      for (const path of [
        `/api/v1/external/projects/proj-a/search?q=${long}`,
        `/api/v1/external/search?projectIds=proj-a&q=${long}`,
      ]) {
        const res = await handleExternalReadRequest(req(path, token), env(testDb))
        const body = (await res!.json()) as { error: { code: string; message: string } }
        expect(res!.status).toBe(400)
        expect(body.error.code).toBe("validation_failed")
        expect(body.error.message).toContain("500")
      }
      const ok = await handleExternalReadRequest(
        req(`/api/v1/external/projects/proj-a/search?q=${"a".repeat(500)}`, token),
        env(testDb),
      )
      expect(ok!.status).toBe(200)
    })

    it("throttles a credential that floods /search", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      // AQU-1843: the budget belongs to the credential's OWNER now.
      await bumpRateLimit(testDb.db, "external_search", userRateLimitIdentifier(2), 300)
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/search?q=beginning", token),
        env(testDb),
      )
      expect(res!.status).toBe(429)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("rate_limited")
    })

    it("does not throttle one user because another flooded /search", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      await bumpRateLimit(testDb.db, "external_search", userRateLimitIdentifier(1), 300)
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/search?q=beginning", token),
        env(testDb),
      )
      expect(res!.status).toBe(200)
    })

    // AQU-1843 regression guard: these caps were per CREDENTIAL, so minting a
    // second PAT bought a second budget — "300 per 15 minutes" was really
    // "300 times however many tokens you care to create". The cap follows the
    // user; a second credential of the same user finds the budget already spent.
    it("does not give a user a second search budget for a second credential", async () => {
      const first = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const second = await seedCredential(testDb, {
        id: "00000000-0000-0000-0000-000000000002",
        userId: 2,
        projectId: "proj-a",
      })
      await bumpRateLimit(testDb.db, "external_search", userRateLimitIdentifier(2), 300)
      const onFirst = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/search?q=beginning", first),
        env(testDb),
      )
      expect(onFirst!.status).toBe(429)
      const onSecond = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/search?q=beginning", second),
        env(testDb),
      )
      expect(onSecond!.status).toBe(429)
      expect((await onSecond!.json() as { error: { code: string } }).error.code).toBe("rate_limited")
    })
  })

  describe("cells + files reads", () => {
    it("scoped member credential reads files", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files", token),
        env(testDb),
      )
      expect(res!.status).toBe(200)
      const body = (await res!.json()) as { data: Array<{ fileId: string }>; nextCursor: string | null }
      expect(body.data).toHaveLength(1)
      expect(body.data[0].fileId).toBe("file-x")
    })

    it("scoped member credential reads cells for a file", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files/file-x/cells?lane=deflane1", token),
        env(testDb),
      )
      expect(res!.status).toBe(200)
      const body = (await res!.json()) as { data: Array<{ cellId: string; side: string }>; nextCursor: string | null }
      expect(body.data).toHaveLength(2)
      expect(body.data.map((c) => c.side).sort()).toEqual(["source", "target"])
    })

    // AQU-1186: an agent must be able to tell a PENDING AI draft from a value a
    // human committed, otherwise it re-drafts (or "confirms") the copilot's own
    // untouched output. aiDrafted + aiDraft ride the same read as the value.
    it("exposes aiDrafted + aiDraft provenance, distinct from the committed value", async () => {
      const provenance = {
        model: "anthropic/test-drafter",
        provider: "platform",
        promptVersion: "agent-draft-v3-staged-research",
        exampleIds: [],
        generatedAt: 1_700_000_000_000,
        mode: "agent",
        projectState: { sourceLanguage: "en", targetLanguage: "fr", approvedExampleCount: 0 },
      }
      await testDb.pg.query(
        `UPDATE cells SET ai_drafted = 1, ai_draft = $1::jsonb
          WHERE project_id = 'proj-a' AND file_id = 'file-x' AND cell_id = 'cell-1' AND side = 'target'`,
        [JSON.stringify(provenance)],
      )
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files/file-x/cells?lane=deflane1", token),
        env(testDb),
      )
      expect(res!.status).toBe(200)
      const body = (await res!.json()) as {
        data: Array<{ side: string; value: string; aiDrafted?: boolean; aiDraft?: { model: string } | null }>
      }
      const target = body.data.find((c) => c.side === "target")!
      expect(target.value).toBe("Au commencement")
      expect(target.aiDrafted).toBe(true)
      expect(target.aiDraft?.model).toBe("anthropic/test-drafter")

      // A source cell (never AI-drafted) reports the same fields as absent/false,
      // so the distinction is readable rather than inferred.
      const source = body.data.find((c) => c.side === "source")!
      expect(source.aiDrafted).toBe(false)
      expect(source.aiDraft).toBeNull()
    })
  })

  describe("cell history", () => {
    it("scoped member credential reads cell history newest-first", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/cells/cell-1/history", token),
        env(testDb),
      )
      expect(res!.status).toBe(200)
      const body = (await res!.json()) as { data: Array<{ id: string; serverSeq: number }>; nextCursor: string | null }
      expect(body.data.map((e) => e.id)).toEqual(["evt-2", "evt-1"])
    })

    // AQU-730: a PAT reads as its owner, so the wall follows it here too.
    it("hides other lanes' events from a walled member's credential", async () => {
      await testDb.pg.query(
        `INSERT INTO events (id, schema_version, project_id, file_id, cell_id, kind, author, payload, client_ts, server_ts, parent_id, server_seq) VALUES
          ('evt-es', 1, 'proj-a', 'file-x', 'cell-1', 'target.cell.commit', 'alice', '{"value":"mio","laneId":"eslane01"}', 300, 300, NULL, 3),
          ('evt-fr', 1, 'proj-a', 'file-x', 'cell-1', 'target.cell.commit', 'alice', '{"value":"secret","laneId":"frlane01"}', 400, 400, NULL, 4),
          ('evt-old', 1, 'proj-a', 'file-x', 'cell-1', 'target.cell.commit', 'alice', '{"value":"viejo","targetLang":"es"}', 500, 500, NULL, 5)`,
      )
      await testDb.pg.query(
        `INSERT INTO lanes (id, project_id, role, name, legacy_tag) VALUES
          ('frlane01', 'proj-a', 'target', 'French', 'fr'),
          ('eslane01', 'proj-a', 'target', 'Spanish', 'es')`,
      )
      await testDb.pg.query(
        `INSERT INTO project_member_lane_roles (project_id, user_id, lane, role_level)
         VALUES ('proj-a', 2, 'eslane01', 400)`,
      )
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const ids = async (wall: string | undefined) => {
        const res = await handleExternalReadRequest(
          req("/api/v1/external/projects/proj-a/cells/cell-1/history", token),
          { ...env(testDb), LANE_READ_WALL: wall },
        )
        return ((await res!.json()) as { data: Array<{ id: string }> }).data.map((e) => e.id)
      }
      // Both evt-old and evt-2 predate lane ids. evt-old names its lane by tag
      // and is placed on it. evt-2 names none, and this project has no default
      // lane, so it stays hidden, as on the in-app route.
      expect(await ids("1")).toEqual(["evt-old", "evt-es", "evt-1"])
      expect(await ids(undefined)).toEqual(["evt-old", "evt-fr", "evt-es", "evt-2", "evt-1"])
    })
  })

  // [Pen test] API security & data exposure (2026-08-27): /me, /projects,
  // /files, /files/:fileId/cells, and /cells/:cellId/history had no throttle
  // at all until this fix — only /search did.
  describe("read rate limiting", () => {
    it("throttles a credential that floods /me", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      await bumpRateLimit(testDb.db, "external_read", userRateLimitIdentifier(2), 300)
      const res = await handleExternalReadRequest(req("/api/v1/external/me", token), env(testDb))
      expect(res!.status).toBe(429)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("rate_limited")
    })

    it("throttles a credential that floods /projects", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      await bumpRateLimit(testDb.db, "external_read", userRateLimitIdentifier(2), 300)
      const res = await handleExternalReadRequest(req("/api/v1/external/projects", token), env(testDb))
      expect(res!.status).toBe(429)
    })

    it("throttles a credential that floods /files", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      await bumpRateLimit(testDb.db, "external_read", userRateLimitIdentifier(2), 300)
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files", token),
        env(testDb),
      )
      expect(res!.status).toBe(429)
    })

    it("throttles a credential that floods /files/:fileId/cells", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      await bumpRateLimit(testDb.db, "external_read", userRateLimitIdentifier(2), 300)
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files/file-x/cells?lane=deflane1", token),
        env(testDb),
      )
      expect(res!.status).toBe(429)
    })

    it("throttles a credential that floods /cells/:cellId/history", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      await bumpRateLimit(testDb.db, "external_read", userRateLimitIdentifier(2), 300)
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/cells/cell-1/history", token),
        env(testDb),
      )
      expect(res!.status).toBe(429)
    })

    it("does not throttle a fresh credential across these routes", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      for (const path of [
        "/api/v1/external/me",
        "/api/v1/external/projects",
        "/api/v1/external/projects/proj-a/files",
        "/api/v1/external/projects/proj-a/files/file-x/cells?lane=deflane1",
        "/api/v1/external/projects/proj-a/cells/cell-1/history",
      ]) {
        const res = await handleExternalReadRequest(req(path, token), env(testDb))
        expect(res!.status).toBe(200)
      }
    })
  })

  describe("permission and scope errors", () => {
    it("wrong-project-scoped credential -> scope_denied", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-b" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files", token),
        env(testDb),
      )
      expect(res!.status).toBe(403)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("scope_denied")
    })

    it("wrong-org-scoped credential -> scope_denied", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, orgId: 999 })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files", token),
        env(testDb),
      )
      expect(res!.status).toBe(403)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("scope_denied")
    })

    it("revoked credential -> permission_denied", async () => {
      const token = await seedCredential(testDb, {
        id: CRED_1,
        userId: 2,
        projectId: "proj-a",
        revoked: true,
      })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files", token),
        env(testDb),
      )
      expect(res!.status).toBe(401)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("permission_denied")
    })

    it("expired credential -> permission_denied", async () => {
      const token = await seedCredential(testDb, {
        id: CRED_1,
        userId: 2,
        projectId: "proj-a",
        expired: true,
      })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files", token),
        env(testDb),
      )
      expect(res!.status).toBe(401)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("permission_denied")
    })

    it("non-member user's credential -> permission_denied", async () => {
      await testDb.pg.query(
        `INSERT INTO users (id, username, email, password_hash) VALUES (3, 'stranger', 'stranger@x.com', 'h')`,
      )
      const token = await seedCredential(testDb, { id: CRED_1, userId: 3 })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files", token),
        env(testDb),
      )
      expect(res!.status).toBe(403)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("permission_denied")
    })

    it("missing bearer token -> permission_denied", async () => {
      const res = await handleExternalReadRequest(req("/api/v1/external/projects/proj-a/files"), env(testDb))
      expect(res!.status).toBe(401)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("permission_denied")
    })

    it("unknown project -> not_found", async () => {
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })
      const res = await handleExternalReadRequest(
        req("/api/v1/external/projects/does-not-exist/files", token),
        env(testDb),
      )
      expect(res!.status).toBe(404)
      const body = (await res!.json()) as { error: { code: string } }
      expect(body.error.code).toBe("not_found")
    })
  })

  describe("pagination", () => {
    it("returns stable pages and a null terminal cursor", async () => {
      // Add a couple more source/target cell pairs so pagination has >1 page.
      for (const n of [2, 3, 4]) {
        await testDb.pg.query(
          `INSERT INTO cells (project_id, file_id, cell_id, side, value, event_id, last_edit_at, word_count)
           VALUES ('proj-a', 'file-x', $1, 'source', $2, $3, $4, 1)`,
          [`cell-${n}`, `source text ${n}`, `evt-src-${n}`, 1000 + n],
        )
      }
      const token = await seedCredential(testDb, { id: CRED_1, userId: 2, projectId: "proj-a" })

      const page1Res = await handleExternalReadRequest(
        req("/api/v1/external/projects/proj-a/files/file-x/cells?lane=deflane1&limit=2", token),
        env(testDb),
      )
      const page1 = (await page1Res!.json()) as {
        data: Array<{ cellId: string }>
        nextCursor: string | null
      }
      expect(page1.data).toHaveLength(2)
      expect(page1.nextCursor).not.toBeNull()

      const page2Res = await handleExternalReadRequest(
        req(`/api/v1/external/projects/proj-a/files/file-x/cells?lane=deflane1&limit=2&cursor=${encodeURIComponent(page1.nextCursor as string)}`, token),
        env(testDb),
      )
      const page2 = (await page2Res!.json()) as {
        data: Array<{ cellId: string }>
        nextCursor: string | null
      }
      expect(page2.data.length).toBeGreaterThan(0)
      // No overlap between pages.
      const page1Ids = new Set(page1.data.map((c) => c.cellId))
      for (const c of page2.data) expect(page1Ids.has(c.cellId)).toBe(false)

      // Walk to the end; the final page's nextCursor must be null.
      let cursor = page2.nextCursor
      let guard = 0
      while (cursor !== null && guard < 10) {
        guard++
        const res = await handleExternalReadRequest(
          req(`/api/v1/external/projects/proj-a/files/file-x/cells?lane=deflane1&limit=2&cursor=${encodeURIComponent(cursor)}`, token),
          env(testDb),
        )
        const body = (await res!.json()) as { data: unknown[]; nextCursor: string | null }
        cursor = body.nextCursor
      }
      expect(cursor).toBeNull()
    })
  })
})
