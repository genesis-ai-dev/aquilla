// The connector's invite by email, auth-worker's half (AQU-2966).
//
// The shared secret proves the caller is sync-worker; `x-acting-user-id` names
// a person and grants nothing, so their role is checked here as well. A retried
// commit must never email the same person twice.
import { env } from "cloudflare:test"
import { beforeEach, describe, expect, it, vi } from "vitest"
import app from "../index"
import { seedUser } from "./helpers/db"
import { ROLE } from "../types"

const SECRET = "sync-shared-secret"
const PROJECT = "proj-invite-internal"
const MAINTAINER_ID = 8201
const LEAD_ID = 8202

const send = vi.fn(async (_mail: { to: string[]; text: string }) => {})

function invite(
  body: unknown,
  opts: { secret?: string; actingUserId?: number } = {},
): Promise<Response> {
  return Promise.resolve(
    app.request(
      `/api/v2/internal/projects/${PROJECT}/invites`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${opts.secret ?? SECRET}`,
          "x-acting-user-id": String(opts.actingUserId ?? MAINTAINER_ID),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
      { ...env, SYNC_SECRET_KEY: SECRET, EMAIL: { send } },
    ),
  )
}

async function invites() {
  const rows = await env.AQUILLA_PG.prepare(
    "SELECT token, email, role_level, created_by, scope_lanes FROM project_invites WHERE project_id = ?",
  )
    .bind(PROJECT)
    .all<{ token: string; email: string; role_level: number; created_by: number; scope_lanes: string | null }>()
  return rows.results ?? []
}

beforeEach(async () => {
  send.mockClear()
  send.mockImplementation(async () => {})
  await seedUser(MAINTAINER_ID, "invite-maintainer")
  await seedUser(LEAD_ID, "invite-lead")
  const db = env.AQUILLA_PG
  await db.prepare("DELETE FROM project_invites WHERE project_id = ?").bind(PROJECT).run()
  await db
    .prepare("INSERT INTO projects (id, name, created_by) VALUES (?, 'Mark', ?) ON CONFLICT (id) DO NOTHING")
    .bind(PROJECT, MAINTAINER_ID)
    .run()
  for (const [id, role] of [[MAINTAINER_ID, ROLE.MAINTAINER], [LEAD_ID, ROLE.PROJECT_LEAD]]) {
    await db
      .prepare(
        `INSERT INTO project_members (project_id, user_id, role_level) VALUES (?, ?, ?)
         ON CONFLICT (project_id, user_id) DO UPDATE SET role_level = excluded.role_level`,
      )
      .bind(PROJECT, id, role)
      .run()
  }
})

describe("POST /api/v2/internal/projects/:projectId/invites", () => {
  it("emails a working join link and never returns the token", async () => {
    const res = await invite({ email: "new@partner.org", role: ROLE.CONTRIBUTOR })
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(JSON.parse(text)).toMatchObject({ status: "invited", emailed: true })

    const [row] = await invites()
    expect(row).toMatchObject({ email: "new@partner.org", scope_lanes: null })
    expect(Number(row.role_level)).toBe(ROLE.CONTRIBUTOR)
    expect(Number(row.created_by)).toBe(MAINTAINER_ID)
    expect(text).not.toContain(row.token)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0].to).toEqual(["new@partner.org"])
    expect(send.mock.calls[0][0].text).toContain(`/join/${row.token}`)
  })

  it("does not email the same person again on a retry", async () => {
    await invite({ email: "new@partner.org", role: ROLE.CONTRIBUTOR })
    const again = await invite({ email: "NEW@partner.org", role: ROLE.CONTRIBUTOR })
    expect(await again.json()).toMatchObject({ status: "already_pending", emailed: false })
    expect(send).toHaveBeenCalledTimes(1)
    expect(await invites()).toHaveLength(1)
  })

  it("keeps the invite and says the email did not go out when sending fails", async () => {
    send.mockRejectedValueOnce(new Error("bounced"))
    const res = await invite({ email: "new@partner.org", role: ROLE.CONTRIBUTOR })
    expect(await res.json()).toMatchObject({ status: "invited", emailed: false })
    expect(await invites()).toHaveLength(1)
  })

  it("refuses a role above what a link may grant", async () => {
    const res = await invite({ email: "new@partner.org", role: ROLE.PROJECT_LEAD })
    expect(res.status).toBe(400)
    expect(await invites()).toHaveLength(0)
  })

  it("refuses an acting user below maintainer, and a wrong secret", async () => {
    expect((await invite({ email: "a@b.org", role: 400 }, { actingUserId: LEAD_ID })).status).toBe(403)
    expect((await invite({ email: "a@b.org", role: 400 }, { secret: "nope" })).status).toBe(401)
    expect(await invites()).toHaveLength(0)
    expect(send).not.toHaveBeenCalled()
  })
})
