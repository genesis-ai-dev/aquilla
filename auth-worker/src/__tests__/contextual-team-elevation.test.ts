// OPSEC review 2026-11-30 (OPS-60): the Autopilot / team-channel routers'
// write floors are satisfied by platform-admin power alone, on every project
// on the platform — thirteen writes across FIVE route modules, all of them
// resting on one shared helper that makes no elevation decision.
//
// `requireRole` in routes/_contextual-helpers.ts calls `resolveProjectRole`
// and compares the level to a floor. `resolveProjectRole` contributes
// { source: "platform", level: 700 } for every platform operator, and the
// floors in question are ROLE.CONTRIBUTOR (400), ROLE.MAINTAINER (600) and
// ROLE.PROJECT_LEAD (500) — so `role.level < floor` is false by definition
// for an un-elevated admin JWT on a project they hold no grant on.
//
// Why this is worse than "thirteen more un-gated writes":
//
//   1. IT SPENDS THE TENANT'S MONEY. `POST /contextual/runs` is admission to
//      the paid pipeline — its own comment says the AI-budget guard and the
//      org credit guard run "BEFORE any work starts", and one start fans out
//      to up to MAX_PROJECT_FILES runs. `continue` / `continue-all` on
//      `/runs/:runId/:action` "first buy budget" — a batch, or the whole
//      remaining scope. `/contextual/bible-check` is metered into
//      agent_cost_meter. release-gate.ts names the exact harm in its own
//      header: spending "its org's model budget on work nobody switched on".
//   2. IT IS THE AGENT-OUTPUT APPROVAL GATE. CLAUDE.md's AQU-AGENT rule is
//      that agent writes land as staged changesets behind a human approval
//      gate, never direct commits. `POST /contextual/drafts/:draftId/review`
//      IS that gate for the contextual pipeline, and `reject` has no
//      projection precondition at all — an un-elevated operator can discard
//      the tenant's staged translation output, or approve it into their
//      content. The sibling gate next door, routes/changeset-approvals.ts,
//      was given exactly this elevation check by OPS-47; this one was not.
//   3. IT FORGES A VOICE IN A SHARED RECORD. routes/team.ts's own comment on
//      `POST /team/messages` reads: "The author is the authenticated session,
//      never the request body: a forged author is the one thing a shared
//      history cannot survive." That holds for the body and not for the
//      grant — an operator with no role on the project posts into the
//      tenant's team channel as themselves, and `/team/handoffs/:id/answer`
//      closes a human expert's open question in the same record.
//   4. IT STEERS THE AGENT. `/contextual/steering` appends steering that a
//      parked run wakes and applies; `/contextual/decisions/:id/:action`
//      answers the blocking questions the pipeline asked, and an `answer` on
//      a profile-slot fact writes the project's own profile;
//      `PUT /contextual/segmentation` changes "what every future run drafts".
//
// The rule under test: on these THIRTEEN writes, platform power is stripped
// unless the session is elevated, then each route's own floor is re-applied
// to what genuinely remains. The READS are deliberately left open — AQU-2003
// priced un-elevated platform access as read-only on our own content, not
// refused, and 11-09 / 11-16 / 11-23 kept their reads open on the same
// grounds.
//
// Base test allowlist is ADMIN_EMAILS=root@example.com (pg-test-env), so the
// seeded "root" user is the platform admin.

import { env } from "cloudflare:test"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import app from "../index"
import { authHeader, jwtFor, seedUser } from "./helpers/db"
import { ROLE } from "../types"
import { AUTOPILOT_RELEASE_KEY } from "../lib/contextual/release-gate"
import { raiseDecision } from "../../../db/shared/contextual-decisions"

const ROOT_ID = 7
/** The tenant project root reaches ONLY through platform power. */
const TENANT = "ctx-tenant"
/** root's OWN org's project, where they hold a genuine lead grant. */
const OWN = "ctx-root-own"
const FILE = "ctx-file"

const sql = (query: string, ...binds: unknown[]) =>
  env.AQUILLA_PG.prepare(query)
    .bind(...binds)
    .run()

async function setReleased(projectId: string): Promise<void> {
  await sql(
    `INSERT INTO project_settings (project_id, settings, version, updated_by)
     VALUES (?, ?, 1, 1)
     ON CONFLICT (project_id) DO UPDATE SET settings = EXCLUDED.settings`,
    projectId,
    JSON.stringify({ [AUTOPILOT_RELEASE_KEY]: true }),
  )
}

/** `lanes.id` is the primary key project-wide, so each project gets its own. */
const laneFor = (projectId: string): string => `lane-${projectId}`

/** A run to terminate / steer, and a draft to review, on `projectId`. */
async function seedRunAndDraft(projectId: string, runId: string, draftId: string): Promise<void> {
  const lane = laneFor(projectId)
  await sql(
    `INSERT INTO lanes (id, project_id, role, name) VALUES (?, ?, 'target', 'Target')`,
    lane,
    projectId,
  )
  await sql(
    `INSERT INTO contextual_runs (id, project_id, file_id, lane_id, status, initiated_by, role_snapshot)
     VALUES (?, ?, ?, ?, 'running', 'tenant-contributor', ?)`,
    runId,
    projectId,
    FILE,
    lane,
    JSON.stringify({ userId: 3, username: "tenant-contributor", level: ROLE.CONTRIBUTOR }),
  )
  await sql(
    `INSERT INTO contextual_drafts (id, run_id, project_id, file_id, cell_id, lane_id, text, status)
     VALUES (?, ?, ?, ?, 'cell-1', ?, 'the tenant''s staged output', 'proposed')`,
    draftId,
    runId,
    projectId,
    FILE,
    lane,
  )
}

beforeEach(async () => {
  env.ADMIN_REQUIRE_ELEVATION = "true"

  await seedUser(1, "tenant-owner")
  await seedUser(2, "tenant-lead")
  await seedUser(3, "tenant-contributor")
  await seedUser(4, "tenant-viewer")
  await seedUser(ROOT_ID, "root")

  // Org 1 is the tenant. Org 2 is root's own, where the controls live.
  await sql(
    `INSERT INTO organizations (id, name, owner_user_id) VALUES
       (1, 'Tenant Org', 1), (2, 'Root Org', ?)`,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO org_members (org_id, user_id, role_level, granted_by) VALUES
       (1, 1, 700, 1), (1, 2, 500, 1), (1, 3, 400, 1), (1, 4, 100, 1), (2, ?, 600, ?)`,
    ROOT_ID,
    ROOT_ID,
  )
  await sql(
    `INSERT INTO projects (id, name, org_id, created_by) VALUES
       (?, 'Tenant Autopilot', 1, 1), (?, 'Root Own', 2, ?)`,
    TENANT,
    OWN,
    ROOT_ID,
  )
  // root's GENUINE lead grant on their own org's project. Without it the
  // de-escalated answer would be null and the controls could not tell
  // "narrowed correctly" from "locked the operator out of their own work".
  await sql(
    `INSERT INTO project_members (project_id, user_id, role_level, granted_by) VALUES
       (?, 2, ?, 1), (?, 3, ?, 1), (?, 4, ?, 1), (?, ?, ?, ?)`,
    TENANT,
    ROLE.PROJECT_LEAD,
    TENANT,
    ROLE.CONTRIBUTOR,
    TENANT,
    ROLE.VIEWER,
    OWN,
    ROOT_ID,
    ROLE.PROJECT_LEAD,
    ROOT_ID,
  )

  await setReleased(TENANT)
  await setReleased(OWN)
  await seedRunAndDraft(TENANT, "run-tenant", "draft-tenant")
  await seedRunAndDraft(OWN, "run-own", "draft-own")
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

const errorOf = async (res: Response): Promise<{ code: string; message: string }> => {
  const payload = (await res.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string }
  }
  return { code: payload.error?.code ?? "", message: payload.error?.message ?? "" }
}

/** Every write this pass gates, as a callable. `p` is the project to aim at. */
const WRITES: Record<
  string,
  { call: (as: string, p: string, jwt?: string) => Promise<Response>; act: string }
> = {
  "POST /contextual/runs/:runId/terminate": {
    act: "control an Autopilot run",
    call: (as, p, jwt) =>
      call(
        as,
        "POST",
        `/api/v2/projects/${p}/contextual/runs/${p === TENANT ? "run-tenant" : "run-own"}/terminate`,
        undefined,
        jwt,
      ),
  },
  "POST /contextual/steering": {
    act: "steer an Autopilot run",
    call: (as, p, jwt) =>
      call(
        as,
        "POST",
        `/api/v2/projects/${p}/contextual/steering`,
        {
          kind: "direction",
          body: "use the formal register",
          runId: p === TENANT ? "run-tenant" : "run-own",
        },
        jwt,
      ),
  },
  "POST /contextual/drafts/:draftId/review": {
    act: "review an Autopilot draft",
    call: (as, p, jwt) =>
      call(
        as,
        "POST",
        `/api/v2/projects/${p}/contextual/drafts/${p === TENANT ? "draft-tenant" : "draft-own"}/review`,
        { action: "rejected" },
        jwt,
      ),
  },
  "PUT /contextual/segmentation": {
    act: "change a project's segmentation",
    call: (as, p, jwt) =>
      call(
        as,
        "PUT",
        `/api/v2/projects/${p}/contextual/segmentation?fileId=${FILE}`,
        { strategy: "fixed", fixedSize: 4 },
        jwt,
      ),
  },
  "POST /contextual/bible-check": {
    act: "start a Bible-data check",
    call: (as, p, jwt) =>
      call(as, "POST", `/api/v2/projects/${p}/contextual/bible-check`, { fileId: FILE }, jwt),
  },
  "POST /team/messages": {
    act: "post to the team channel",
    call: (as, p, jwt) =>
      call(as, "POST", `/api/v2/projects/${p}/team/messages`, { text: "ship it" }, jwt),
  },
  "POST /team/handoffs": {
    act: "raise a team handoff",
    call: (as, p, jwt) =>
      call(as, "POST", `/api/v2/projects/${p}/team/handoffs`, { question: "which register?" }, jwt),
  },
}

/** Reads that must STAY open to an un-elevated operator (AQU-2003). */
const READS: Record<string, string> = {
  overview: "contextual/overview",
  runs: "contextual/runs",
  drafts: `contextual/drafts?fileId=${FILE}`,
  segmentation: `contextual/segmentation?fileId=${FILE}`,
  decisions: "contextual/decisions",
  messages: "team/messages",
  handoffs: "team/handoffs",
}

describe("OPS-60 — Autopilot & team-channel writes need elevation", () => {
  describe("un-elevated platform admin is refused on a tenant project", () => {
    for (const [name, write] of Object.entries(WRITES)) {
      it(`${name} is refused with the elevation wording`, async () => {
        const res = await write.call("root", TENANT)
        expect(res.status).toBe(403)
        const { code, message } = await errorOf(res)
        expect(code).toBe("permission_denied")
        expect(message).toBe(
          `elevation required to ${write.act} with platform-admin access`,
        )
      })
    }

    // The two routes whose write is reached through a sub-action, kept
    // separate because each needs its own seeded row.
    it("POST /team/handoffs/:handoffId/answer is refused", async () => {
      const raised = await call("tenant-contributor", "POST", `/api/v2/projects/${TENANT}/team/handoffs`, {
        question: "which register for ⲛⲟⲩⲧⲉ?",
      })
      expect(raised.status).toBe(201)
      const { handoff } = (await raised.json()) as { handoff: { id: string } }

      const res = await call(
        "root",
        "POST",
        `/api/v2/projects/${TENANT}/team/handoffs/${handoff.id}/answer`,
        { answer: "the formal one" },
      )
      expect(res.status).toBe(403)
      expect((await errorOf(res)).message).toBe(
        "elevation required to resolve a team handoff with platform-admin access",
      )
    })

    it("POST /contextual/decisions/:decisionId/dismiss is refused", async () => {
      const decision = await raiseDecision(env.AQUILLA_PG, {
        projectId: TENANT,
        runId: "run-tenant",
        fileId: FILE,
        reason: "ambiguous divine name",
      })
      const res = await call(
        "root",
        "POST",
        `/api/v2/projects/${TENANT}/contextual/decisions/${decision.id}/dismiss`,
      )
      expect(res.status).toBe(403)
      expect((await errorOf(res)).message).toBe(
        "elevation required to resolve an Autopilot decision with platform-admin access",
      )
    })
  })

  describe("the tenant's own people are unaffected", () => {
    it("a contributor still posts, raises and reviews", async () => {
      const msg = await call("tenant-contributor", "POST", `/api/v2/projects/${TENANT}/team/messages`, {
        text: "ship it",
      })
      expect(msg.status).toBe(201)

      const handoff = await call("tenant-contributor", "POST", `/api/v2/projects/${TENANT}/team/handoffs`, {
        question: "which register?",
      })
      expect(handoff.status).toBe(201)

      const review = await WRITES["POST /contextual/drafts/:draftId/review"].call(
        "tenant-contributor",
        TENANT,
      )
      expect(review.status).toBe(200)
    })

    it("a project lead still changes the segmentation", async () => {
      const res = await WRITES["PUT /contextual/segmentation"].call("tenant-lead", TENANT)
      expect(res.status).toBe(200)
    })

    it("a viewer below the floor gets the byte-identical pre-OPS-60 refusal", async () => {
      const res = await call("tenant-viewer", "POST", `/api/v2/projects/${TENANT}/team/messages`, {
        text: "nope",
      })
      expect(res.status).toBe(403)
      const { code, message } = await errorOf(res)
      expect(code).toBe("permission_denied")
      // The genuine floor is checked FIRST, so a non-admin never sees the new
      // elevation wording — this is the string the route emitted before.
      expect(message).toBe("you do not have sufficient access on this project")
    })
  })

  describe("the operator keeps their own work and their elevated power", () => {
    it("an operator who genuinely leads their own project writes un-elevated", async () => {
      const seg = await WRITES["PUT /contextual/segmentation"].call("root", OWN)
      expect(seg.status).toBe(200)

      const msg = await call("root", "POST", `/api/v2/projects/${OWN}/team/messages`, {
        text: "on my own project",
      })
      expect(msg.status).toBe(201)
    })

    it("an ELEVATED operator is admitted on the tenant project and the write happens", async () => {
      const jwt = await jwtFor("root")
      await elevate(jwt)

      const msg = await call("root", "POST", `/api/v2/projects/${TENANT}/team/messages`, { text: "support" }, jwt)
      expect(msg.status).toBe(201)

      const review = await WRITES["POST /contextual/drafts/:draftId/review"].call("root", TENANT, jwt)
      expect(review.status).toBe(200)
      const after = await env.AQUILLA_PG.prepare(
        "SELECT status FROM contextual_drafts WHERE id = 'draft-tenant'",
      ).first<{ status: string }>()
      expect(after?.status).toBe("rejected")
    })
  })

  describe("reads stay open to an un-elevated operator (AQU-2003)", () => {
    for (const [name, path] of Object.entries(READS)) {
      it(`GET ${name} is not refused`, async () => {
        const res = await call("root", "GET", `/api/v2/projects/${TENANT}/${path}`)
        expect(res.status).toBe(200)
      })
    }
  })
})
