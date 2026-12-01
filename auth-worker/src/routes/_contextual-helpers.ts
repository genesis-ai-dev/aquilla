// Shared helpers for the contextual routers (routes/contextual.ts,
// routes/contextual-decisions.ts, routes/team.ts and
// routes/team-handoffs.ts). Pure moves out of those routers — no behaviour
// change. Kept in a leading-underscore file so it reads as an internal
// helper module, not a router of its own.

import type { Context } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import type { AquillaDb } from "../../../db/shim/postgres"
import type { AuthHonoEnv } from "../middleware/auth"
import { resolveProjectRole } from "../services/project-permissions"
import { roleWithoutUnelevatedAdmin } from "../services/elevation-gate"
import {
  AUTOPILOT_DISABLED_MESSAGE,
  isAutopilotReleased,
} from "../lib/contextual/release-gate"

type ErrorCode =
  | "not_found"
  | "permission_denied"
  | "validation_failed"
  | "context_required"
  | "invalid_state"
  | "not_projected"
  | "run_exists"
  | "credit_cap_exceeded"
  | "not_configured"
  | "segmentation_failed"
  | "usage_rehearsal_unavailable"
  | "usage_accounting_unavailable"
  | "weekly_ai_allowance_exhausted"
  | "release_disabled"
  /** AQU-1847 — per-user autopilot start throttle. */
  | "start_throttled"
  // AQU-1690: "Check with Bible data" (routes/contextual-bible-check.ts).
  | "bible_data_off"
  | "no_bible_refs"
  | "bible_data_unavailable"

export function errorJson(code: ErrorCode, message: string, status: ContentfulStatusCode, details?: unknown) {
  return {
    body: { error: { code, message, ...(details !== undefined ? { details } : {}) } },
    status,
  } as const
}

export async function requireRole(
  c: Context<AuthHonoEnv>,
  projectId: string,
  floor: number,
): Promise<{ ok: true; level: number } | { ok: false; res: Response }> {
  const user = c.get("user")
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role || role.level < floor) {
    const { body, status } = errorJson(
      "permission_denied",
      "you do not have sufficient access on this project",
      403,
    )
    return { ok: false, res: c.json(body, status) }
  }
  return { ok: true, level: role.level }
}

/**
 * OPS-60 (OPSEC review 2026-11-30): the WRITE gate for all four contextual /
 * team routers, and the reason this file has two gates instead of one.
 *
 * `requireRole` above resolves through `resolveProjectRole`, which contributes
 * `{ source: "platform", level: 700 }` for every platform operator. Every
 * floor these routers use is below that — CONTRIBUTOR (400), PROJECT_LEAD
 * (500), MAINTAINER (600) — so an un-elevated admin JWT cleared all thirteen
 * of their writes on every project on the platform: starting and continuing
 * paid Autopilot runs, reviewing (or discarding) staged drafts, steering runs,
 * answering the pipeline's blocking decisions, re-cutting a file's
 * segmentation, and speaking in the tenant's team channel.
 *
 * So: strip platform power unless the session is elevated, then re-apply the
 * route's own floor to what genuinely remains — the OPS-53 / OPS-56 / OPS-58
 * shape. An operator who genuinely holds the floor on the project is
 * unaffected, and `roleWithoutUnelevatedAdmin` (not `projectElevationDenial`)
 * is what makes that true: `source === "platform"` also describes an operator
 * who is a real Maintainer of this project's own org.
 *
 * The genuine floor is checked FIRST, so an ordinary contributor's refusal
 * stays byte-identical to the pre-OPS-60 wording and only an operator
 * resting on platform power ever sees the elevation message.
 *
 * The READS deliberately keep using `requireRole`: AQU-2003 priced
 * un-elevated platform access as read-only on our own content rather than
 * refused, and 11-09, 11-16 and 11-23 left their reads open on the same
 * grounds.
 */
export async function requireWriteRole(
  c: Context<AuthHonoEnv>,
  projectId: string,
  floor: number,
  /** Spliced into the 403 as "elevation required to ${action} with …". */
  action: string,
): Promise<{ ok: true; level: number } | { ok: false; res: Response }> {
  const user = c.get("user")
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role || role.level < floor) {
    const { body, status } = errorJson(
      "permission_denied",
      "you do not have sufficient access on this project",
      403,
    )
    return { ok: false, res: c.json(body, status) }
  }
  const effective = await roleWithoutUnelevatedAdmin(c, user, projectId, role)
  if (!effective || effective.level < floor) {
    const { body, status } = errorJson(
      "permission_denied",
      `elevation required to ${action} with platform-admin access`,
      403,
    )
    return { ok: false, res: c.json(body, status) }
  }
  // The DE-ESCALATED level, deliberately: callers feed `gate.level` to the
  // lane read wall and into `role_snapshot`, and both should record what the
  // caller genuinely holds rather than the platform contribution.
  return { ok: true, level: effective.level }
}

/**
 * AQU-1050: the server side of the Autopilot release flag, for the routes
 * that START or CONTINUE agent work. See lib/contextual/release-gate.ts for
 * which surfaces are gated and — just as deliberately — which are not.
 *
 * 409 rather than 404: the project and the route both exist, and its history
 * is still readable through the GET siblings next door. 404 would tell a
 * client that switched the flag off mid-session that its runs had vanished.
 */
export async function requireAutopilotReleased(
  c: Context<AuthHonoEnv>,
  projectId: string,
): Promise<{ ok: true } | { ok: false; res: Response }> {
  if (await isAutopilotReleased(c.env.AQUILLA_PG, projectId)) return { ok: true }
  const { body, status } = errorJson("release_disabled", AUTOPILOT_DISABLED_MESSAGE, 409)
  return { ok: false, res: c.json(body, status) }
}

/**
 * Writes stop on an archived/inactive project; reads keep working so the
 * history stays auditable. Moved here from routes/team.ts (where it mirrored
 * the AQU-1049 donor's `requireActiveProject`) when the handoff router became
 * its second caller.
 */
export async function projectIsActive(
  db: AquillaDb,
  projectId: string,
): Promise<boolean> {
  const row = await db
    .prepare("SELECT is_active, archived_at FROM projects WHERE id = ?")
    .bind(projectId)
    .first<{ is_active: boolean; archived_at: string | null }>()
  return !!row && !!row.is_active && !row.archived_at
}
