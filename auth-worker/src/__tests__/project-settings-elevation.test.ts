// OPSEC review 2026-12-07 (OPS-62): every write on the project-settings
// router — the settings blob itself and the six lane-row writes behind the
// Languages card — is satisfied by platform-admin power alone, on every
// project on the platform.
//
// The mechanism is the one OPS-51/53/56/58/60 each found in a different
// router. `resolveProjectRole` contributes `{ source: "platform", level: 700 }`
// for every platform operator (services/project-permissions.ts), and every
// floor this router uses is below that:
//
//   * `SETTINGS_WRITE_MIN_ROLE` = ROLE.MAINTAINER (600) on the settings blob,
//   * `getLanguageEditMinRoleForProject` — ROLE.PROJECT_LEAD (500) unless the
//     org stored a stricter one — on all five lane-row writes,
//   * ROLE.PROJECT_LEAD (500) on the split-cast copy.
//
// so `role.level < floor` is false by definition for an un-elevated admin JWT
// on a project they hold no grant on.
//
// Why this is worse than "seven more un-gated writes":
//
//   1. THE SETTINGS BLOB IS WHERE THIS PROJECT'S OWN FLOORS LIVE. AQU-1771's
//      `visibilityFloorWriteRefusal` and AQU-2305's `importFloorWriteRefusal`
//      only enforce "stricter than the org", so an operator could loosen a
//      tenant's project-level visibility and import floors back to the org
//      value, and flip `projectLeadsManageVoices`, which is the gate
//      member-scopes' voice wall reads.
//   2. CREATING A LANE WRITES LANE GRANTS. `POST /lanes` takes a `grants`
//      body of user ids and team ids (AQU-2355) and writes them through
//      `applyNewLaneGrants` — the same lane-grant rows the read wall enforces
//      and that OPS-56 closed one PUT away from here.
//   3. ARCHIVING A LANE IS A HARD WRITE-LOCK ON OTHER PEOPLE'S WORK. AQU-1462
//      / AQU-1463 made archiving a write-lock, and this router's own comment
//      says archiving a busy lane "interrupts a translator mid-session".
//   4. `translationInstructions` AND `draftingSettings` RIDE IN EVERY DRAFTING
//      PROMPT (AQU-2342, AQU-2259), so a settings write steers what the agent
//      writes into the tenant's content — the OPS-60 harm, reached from the
//      other side.
//
// The rule under test: on these SEVEN writes, platform power is stripped
// unless the session is elevated, and the route's own floor is then re-applied
// to what genuinely remains. The READS are deliberately left open — AQU-2003
// priced un-elevated platform access as read-only on our own content rather
// than refused, and 11-09 / 11-16 / 11-23 / 11-30 all kept their reads open on
// the same grounds. Two of those reads sit behind a write floor and are
// recorded as a residual rather than changed here.
//
// Base test allowlist is ADMIN_EMAILS=root@example.com (pg-test-env), so the
// seeded "root" user is the platform admin.

import { env } from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import app from "../index"
import { authHeader, jwtFor, seedUser } from "./helpers/db"
import { ROLE } from "../types"

const ROOT_ID = 7
/** The tenant project root reaches ONLY through platform power. */
const TENANT = "ps-tenant"
/** root's OWN org's project, where they hold a genuine maintainer grant. */
const OWN = "ps-root-own"

const sql = (query: string, ...binds: unknown[]) =>
  env.AQUILLA_PG.prepare(query)
    .bind(...binds)
    .run()

/** A source lane, the default target lane, and a second target lane to edit. */
async function seedLanes(projectId: string): Promise<void> {
  await sql(
    `INSERT INTO lanes (id, project_id, role, name, language, legacy_tag, position) VALUES
       (?, ?, 'source', 'Source', 'English', NULL, 0),
       (?, ?, 'target', 'French', 'French', '', 1),
       (?, ?, 'target', 'Swahili', 'Swahili', 'sw', 2)`,
    `${projectId}-src`,
    projectId,
    `${projectId}-a`,
    projectId,
    `${projectId}-b`,
    projectId,
  )
}

beforeEach(async () => {
  env.ADMIN_REQUIRE_ELEVATION = "true"

  await seedUser(1, "tenant-owner")
  await seedUser(2, "tenant-maintainer")
  await seedUser(3, "tenant-lead")
  await seedUser(4, "tenant-contributor")
  await seedUser(ROOT_ID, "root")

  // Org 1 is the tenant. Org 2 is root's own, where the controls live.
  await sql(
    `INSERT INTO organizations (id, name, owner_user_id) VALUES
       (1, 'Tenant Org', 1), (2, 'Root Org', ?)`,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES
       (1, 1, 700, 1), (1, 2, 600, 1), (2, ?, 600, ?)`,
    ROOT_ID,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES
       (?, 'Tenant Project', 1, 1), (?, 'Root Own', 2, ?)`,
    TENANT,
    OWN,
    ROOT_ID,
  )
  // root's GENUINE maintainer grant on their own org's project. Without it the
  // de-escalated answer would be null and the controls could not tell
  // "narrowed correctly" from "locked the operator out of their own work".
  await sql(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES
       (?, 3, ?, 1), (?, 4, ?, 1), (?, ?, ?, ?)`,
    TENANT,
    ROLE.PROJECT_LEAD,
    TENANT,
    ROLE.CONTRIBUTOR,
    OWN,
    ROOT_ID,
    ROLE.MAINTAINER,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO project_settings (project_id, settings, version, updated_by) VALUES
       (?, '{"validationCount":2}', 1, 1), (?, '{"validationCount":2}', 1, ?)`,
    TENANT,
    OWN,
    ROOT_ID,
  )
  await seedLanes(TENANT)
  await seedLanes(OWN)
})

afterEach(() => {
  env.ADMIN_REQUIRE_ELEVATION = undefined
})

const jwtCache = new Map<string, string>()
const tokenFor = async (as: string): Promise<string> => {
  const cached = jwtCache.get(as)
  if (cached) return cached
  const jwt = await jwtFor(as)
  jwtCache.set(as, jwt)
  return jwt
}

const call = async (
  as: string,
  method: string,
  path: string,
  body?: unknown,
  jwt?: string,
): Promise<Response> =>
  app.request(
    path,
    {
      method,
      headers: authHeader(jwt ?? (await tokenFor(as))),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )

const elevate = async (jwt: string) => {
  const req = await app.request(
    "/api/v2/admin/elevation/request",
    { method: "POST", headers: authHeader(jwt) },
    env,
  )
  const { devCode } = (await req.json()) as { devCode?: string }
  const res = await app.request(
    "/api/v2/admin/elevation/verify",
    { method: "POST", headers: authHeader(jwt), body: JSON.stringify({ code: devCode }) },
    env,
  )
  expect(res.status).toBe(200)
}

const errorOf = async (res: Response): Promise<string> => {
  const payload = (await res.json().catch(() => ({}))) as { error?: string }
  return payload.error ?? ""
}

/** Every write this pass gates, as a callable. `p` is the project to aim at. */
const WRITES: Record<
  string,
  { call: (as: string, p: string, jwt?: string) => Promise<Response>; act: string }
> = {
  "PATCH /settings": {
    act: "change this project's settings",
    call: (as, p, jwt) =>
      call(as, "PATCH", `/api/v2/projects/${p}/settings`, {
        settings: { validationCount: 3 },
        ifMatchVersion: 1,
      }, jwt),
  },
  "POST /lanes": {
    act: "change this project's languages",
    call: (as, p, jwt) =>
      call(as, "POST", `/api/v2/projects/${p}/lanes`, { name: "Amharic", language: "Amharic" }, jwt),
  },
  "PATCH /lanes/:laneId": {
    act: "change this project's languages",
    call: (as, p, jwt) =>
      call(as, "PATCH", `/api/v2/projects/${p}/lanes/${p}-b`, { name: "Renamed" }, jwt),
  },
  "POST /lanes/:laneId/records-audio": {
    act: "change this project's languages",
    call: (as, p, jwt) =>
      call(as, "POST", `/api/v2/projects/${p}/lanes/${p}-b/records-audio`, { recordsAudio: true }, jwt),
  },
  "POST /lanes/:laneId/delivers": {
    act: "change this project's languages",
    call: (as, p, jwt) =>
      call(as, "POST", `/api/v2/projects/${p}/lanes/${p}-b/delivers`, { delivers: "audio" }, jwt),
  },
  "POST /lanes/:laneId/archive": {
    act: "change this project's languages",
    call: (as, p, jwt) =>
      call(as, "POST", `/api/v2/projects/${p}/lanes/${p}-b/archive`, { archived: true }, jwt),
  },
  "POST /split-casts": {
    act: "copy voice casts onto split pieces",
    call: (as, p, jwt) =>
      call(as, "POST", `/api/v2/projects/${p}/split-casts`, {
        fileId: "f1",
        splits: [{ cellId: "c1", sameKindAsFirst: ["c2"] }],
      }, jwt),
  },
  // AQU-2940: per-item voice and cast edits write the tenant's voice rows. It
  // is the same power as a `ttsSettings` save through PATCH /settings, on its
  // own route, so it is gated the same way.
  "POST /settings/tts": {
    act: "change this project's voices",
    call: (as, p, jwt) =>
      call(as, "POST", `/api/v2/projects/${p}/settings/tts`, {
        ops: [{ op: "voice.put", voice: { id: "v1", name: "Narrator" } }],
      }, jwt),
  },
}

/** Reads AQU-2003 leaves open to an un-elevated operator. */
const READS: Record<string, string> = {
  "/settings": "settings",
  "/lanes/grant-candidates": "lanes/grant-candidates",
  "/lanes/:laneId/last-change": `lanes/${TENANT}-b/last-change`,
}

const storedSettings = async (projectId: string): Promise<Record<string, unknown>> => {
  const row = await env.AQUILLA_PG.prepare(
    "SELECT settings FROM project_settings WHERE project_id = ?",
  )
    .bind(projectId)
    .first<{ settings: string }>()
  return JSON.parse(row?.settings ?? "{}") as Record<string, unknown>
}

describe("OPS-62 — project-settings and lane-row writes need elevation", () => {
  describe("un-elevated platform admin is refused on a tenant project", () => {
    for (const [name, write] of Object.entries(WRITES)) {
      it(`${name} is refused with the elevation wording`, async () => {
        const res = await write.call("root", TENANT)
        expect(res.status).toBe(403)
        expect(await errorOf(res)).toBe(
          `elevation required to ${write.act} with platform-admin access`,
        )
      })
    }

    it("the tenant's settings blob and lane rows are untouched", async () => {
      for (const write of Object.values(WRITES)) await write.call("root", TENANT)
      expect(await storedSettings(TENANT)).toEqual({ validationCount: 2 })
      const lanes = await env.AQUILLA_PG.prepare(
        "SELECT id, name, delivers, records_audio, archived_at FROM lanes WHERE project_id = ? ORDER BY position",
      )
        .bind(TENANT)
        .all<{ id: string; name: string; delivers: string | null; records_audio: boolean; archived_at: string | null }>()
      expect(lanes.results?.length).toBe(3)
      const second = lanes.results?.find((lane) => lane.id === `${TENANT}-b`)
      expect(second?.name).toBe("Swahili")
      expect(second?.records_audio).toBeFalsy()
      expect(second?.archived_at).toBeFalsy()
    })

    it("the lane-grant body of POST /lanes writes nothing", async () => {
      const res = await call("root", "POST", `/api/v2/projects/${TENANT}/lanes`, {
        name: "Amharic",
        language: "Amharic",
        grants: { userIds: [4] },
      })
      expect(res.status).toBe(403)
      const grants = await env.AQUILLA_PG.prepare(
        "SELECT COUNT(*) AS n FROM project_member_scopes WHERE project_id = ?",
      )
        .bind(TENANT)
        .first<{ n: number }>()
      expect(Number(grants?.n ?? 0)).toBe(0)
    })
  })

  describe("the tenant's own people are unaffected", () => {
    it("a maintainer still writes the settings blob", async () => {
      const res = await WRITES["PATCH /settings"].call("tenant-maintainer", TENANT)
      expect(res.status).toBe(200)
      expect(await storedSettings(TENANT)).toEqual({ validationCount: 3 })
    })

    it("a project lead still creates, renames and archives a lane", async () => {
      expect((await WRITES["POST /lanes"].call("tenant-lead", TENANT)).status).toBe(201)
      expect((await WRITES["PATCH /lanes/:laneId"].call("tenant-lead", TENANT)).status).toBe(200)
      expect((await WRITES["POST /lanes/:laneId/archive"].call("tenant-lead", TENANT)).status).toBe(200)
    })

    it("a contributor below the floor gets the byte-identical pre-OPS-62 refusals", async () => {
      // The genuine floor is checked FIRST, so a non-admin never sees the new
      // elevation wording — these are the strings the routes emitted before.
      const settings = await WRITES["PATCH /settings"].call("tenant-contributor", TENANT)
      expect(settings.status).toBe(403)
      expect(await errorOf(settings)).toBe(`role >= maintainer (${ROLE.MAINTAINER}) required`)

      const lane = await WRITES["POST /lanes"].call("tenant-contributor", TENANT)
      expect(lane.status).toBe(403)
      expect(await errorOf(lane)).toBe(
        "project lead or higher is required to change this project's languages",
      )

      const split = await WRITES["POST /split-casts"].call("tenant-contributor", TENANT)
      expect(split.status).toBe(403)
      expect(await errorOf(split)).toBe("role >= project lead required")

      // AQU-2940: new with the per-item route, and never the elevation wording.
      const voices = await WRITES["POST /settings/tts"].call("tenant-contributor", TENANT)
      expect(voices.status).toBe(403)
      expect(await errorOf(voices)).toBe(
        `role >= maintainer (${ROLE.MAINTAINER}) required, or a project lead on lanes they can write`,
      )
    })
  })

  describe("the operator keeps their own work and their elevated power", () => {
    it("an operator who genuinely maintains their own project writes un-elevated", async () => {
      expect((await WRITES["PATCH /settings"].call("root", OWN)).status).toBe(200)
      expect(await storedSettings(OWN)).toEqual({ validationCount: 3 })
      expect((await WRITES["POST /lanes"].call("root", OWN)).status).toBe(201)
      expect((await WRITES["PATCH /lanes/:laneId"].call("root", OWN)).status).toBe(200)
    })

    it("an ELEVATED operator is admitted on the tenant project and the write happens", async () => {
      const jwt = await jwtFor("root")
      await elevate(jwt)

      const settings = await WRITES["PATCH /settings"].call("root", TENANT, jwt)
      expect(settings.status).toBe(200)
      expect(await storedSettings(TENANT)).toEqual({ validationCount: 3 })

      const lane = await WRITES["POST /lanes"].call("root", TENANT, jwt)
      expect(lane.status).toBe(201)

      const archived = await WRITES["POST /lanes/:laneId/archive"].call("root", TENANT, jwt)
      expect(archived.status).toBe(200)
      const row = await env.AQUILLA_PG.prepare(
        "SELECT archived_at FROM lanes WHERE id = ?",
      )
        .bind(`${TENANT}-b`)
        .first<{ archived_at: string | null }>()
      expect(row?.archived_at).toBeTruthy()

      // Past the gate, stopped only by the split-piece check — the gate is
      // what this asserts, not the 422.
      const split = await WRITES["POST /split-casts"].call("root", TENANT, jwt)
      expect(split.status).toBe(422)

      const voices = await WRITES["POST /settings/tts"].call("root", TENANT, jwt)
      expect(voices.status).toBe(200)
      const voice = await env.AQUILLA_PG.prepare(
        "SELECT voice ->> 'name' AS name FROM project_tts_voices WHERE project_id = ? AND voice_id = 'v1'",
      )
        .bind(TENANT)
        .first<{ name: string }>()
      expect(voice?.name).toBe("Narrator")
    })
  })

  describe("reads stay open to an un-elevated operator (AQU-2003)", () => {
    for (const [name, suffix] of Object.entries(READS)) {
      it(`GET ${name} is not refused`, async () => {
        const res = await call("root", "GET", `/api/v2/projects/${TENANT}/${suffix}`)
        expect(res.status).toBe(200)
      })
    }
  })
})
