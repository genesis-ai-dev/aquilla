// AQU-1808 — adding someone below project lead has to say which lanes.
//
// Omitting the lane list used to mean "every current target lane". That
// silent default is what left a contributor looking at an empty file when
// the grants and the sharer's intent disagreed. The sharer now sends one
// of two explicit choices:
//
//   allCurrentLanes: true   — below project lead: no lane scopes; grants on
//                             every current lane, and a later lane too
//   scopeLanes: [ids]       — those lanes only
//
// Maintainer and above are not lane-scoped. A project lead is: a fresh
// membership that does not name lanes is a snapshot of the lanes that exist
// then (kind "snapshot"), and a named list is those lanes only. A role
// change of someone who is already a member does not ask again: the lanes
// they hold stay, and only the level is rewritten. Raising someone to
// project lead does not reveal a lane. A choice that IS named on the add of
// an existing member replaces their lanes, and a fresh membership starts from
// no lane rows — the rows of a removed membership are not inherited.
//
// AQU-2358 adds a third answer: the reserved `NO_LANE_SCOPE` value, alone in
// `scopeLanes`, means NO lanes. It is stored as that one scope value rather
// than as zero rows, because zero rows is how "every current lane" is already
// stored; see src/lib/lanes/no-lane-access.ts. It applies at every role below
// maintainer, a project lead included — an explicit choice is never replaced
// by the lane snapshot — and mixing it with real lanes or with
// `allCurrentLanes` is refused rather than guessed at.

import { ROLE, type Env } from "../types"
import { loadCurrentTargetLanes, loadTargetLaneIdentities } from "../../../db/shared/lane-visibility"
import { laneScopeIdsForStorage } from "../../../src/lib/lanes/scope-ids"
import type { LaneIdentity } from "../../../src/lib/lanes/read-wall"
import { NO_LANE_SCOPE, grantsNoLaneScopes } from "../../../src/lib/lanes/no-lane-access"
import { resolveInviteLaneScopes } from "./invite-scopes"

export const LANE_CHOICE_REQUIRED = "lane_choice_required"
export const LANE_CHOICE_CONFLICT = "lane_choice_conflict"

export type ExplicitLaneChoice =
  | { ok: true; kind: "skip" | "all" | "snapshot" }
  | { ok: true; kind: "lanes"; laneIds: string[] }
  | {
      ok: false
      code: string
      error: string
      ambiguous?: string[]
      unmatched?: string[]
    }

export async function resolveExplicitLaneChoice(
  env: Pick<Env, "AQUILLA_PG">,
  projectIds: readonly string[],
  input: {
    role: number
    allCurrentLanes?: boolean
    scopeLanes?: readonly string[]
    /** False when this person is already a direct member and only the role is changing. */
    requireChoice: boolean
  },
): Promise<ExplicitLaneChoice> {
  const requested = input.scopeLanes ?? []
  const wantsAll = input.allCurrentLanes === true
  // AQU-2358: "no lanes" is a whole answer, so it travels alone.
  const noLanes = grantsNoLaneScopes(requested)
  if (noLanes && (wantsAll || requested.length > 1)) {
    return {
      ok: false,
      code: LANE_CHOICE_CONFLICT,
      error: "Choose no lanes, every current target lane, or specific lanes — not a mixture.",
    }
  }
  if (input.role >= ROLE.MAINTAINER) return { ok: true, kind: "skip" }
  // Below maintainer every role honours it, a project lead included: an
  // explicit choice is never overwritten by the lead snapshot below.
  if (noLanes) return { ok: true, kind: "lanes", laneIds: [NO_LANE_SCOPE] }
  if (input.role >= ROLE.PROJECT_LEAD) {
    if (wantsAll && requested.length > 0) {
      return {
        ok: false,
        code: LANE_CHOICE_CONFLICT,
        error: "Choose every current target lane or name specific lanes, not both.",
      }
    }
    if (requested.length > 0) {
      const resolved = await resolveInviteLaneScopes(env, projectIds, requested)
      if (!resolved.ok) {
        return {
          ok: false,
          code: "lane_unresolved",
          error:
            projectIds.length > 1
              ? "scopeLanes must each name one lane of these projects"
              : "scopeLanes must each name one lane of this project",
          ...(resolved.ambiguous.length > 0 ? { ambiguous: resolved.ambiguous } : {}),
          ...(resolved.unmatched.length > 0 ? { unmatched: resolved.unmatched } : {}),
        }
      }
      return { ok: true, kind: "lanes", laneIds: resolved.laneIds }
    }
    // A role change keeps the lanes they already hold. A fresh project lead
    // is snapshotted onto the lanes that exist then.
    if (!input.requireChoice) return { ok: true, kind: "skip" }
    return { ok: true, kind: "snapshot" }
  }

  if (wantsAll && requested.length > 0) {
    return {
      ok: false,
      code: LANE_CHOICE_CONFLICT,
      error: "Choose every current target lane or name specific lanes, not both.",
    }
  }
  if (requested.length > 0) {
    const resolved = await resolveInviteLaneScopes(env, projectIds, requested)
    if (!resolved.ok) {
      return {
        ok: false,
        code: "lane_unresolved",
        error:
          projectIds.length > 1
            ? "scopeLanes must each name one lane of these projects"
            : "scopeLanes must each name one lane of this project",
        ...(resolved.ambiguous.length > 0 ? { ambiguous: resolved.ambiguous } : {}),
        ...(resolved.unmatched.length > 0 ? { unmatched: resolved.unmatched } : {}),
      }
    }
    return { ok: true, kind: "lanes", laneIds: resolved.laneIds }
  }
  if (wantsAll) return { ok: true, kind: "all" }
  if (!input.requireChoice) return { ok: true, kind: "skip" }

  for (const projectId of projectIds) {
    const current = await loadCurrentTargetLanes(env.AQUILLA_PG, projectId)
    if (current.length > 0) {
      return {
        ok: false,
        code: LANE_CHOICE_REQUIRED,
        error: "Choose the target lanes for this person, or choose every current target lane.",
      }
    }
  }
  return { ok: true, kind: "skip" }
}

// ──────────────────────────────────────────────────────────────────────────
// [Pen test 2026-12-29] A lane-limited lead hands out only lanes they hold.
//
// A Project Lead who has lane scope rows sees only those target lanes (the
// lane read wall). The lanes editor (routes/member-scopes.ts,
// `mergeLanesALimitedCallerMayGrant`) already refuses to let such a lead grant
// a lane they do not hold. Adding a member and minting an invite link did not
// ask: `resolveExplicitLaneChoice` above takes no caller. So the same lead
// could add a second account as Contributor with `allCurrentLanes: true`, or
// name the hidden lane in `scopeLanes`, and read and write every lane they
// were walled from.
//
// `boundLaneChoiceToCaller` is the missing half. For a caller who holds every
// lane (Maintainer and above, or no lane scope rows) it returns the choice
// unchanged. For a lane-limited caller:
//
//   named lanes        — a lane the caller does not hold, and the person does
//                        not already have, is refused (`lane_not_held`).
//   "every lane"       — becomes "every lane the caller holds". That is every
//   lead snapshot        lane the caller can see, so the add still works and
//   fresh, no choice     the wall is not widened.
//
// Lanes the person already holds outside the caller's set are kept, as the
// lanes editor does: a limited lead cannot take away what they cannot see.
// Someone who already has every lane is not narrowed by this caller.
//
// Like the lanes editor, "holds" reads the caller's own scope rows; a lead
// whose lanes come only from a team attachment has no rows and is treated as
// holding every lane, here and there.
// ──────────────────────────────────────────────────────────────────────────

export const LANE_NOT_HELD = "lane_not_held"

async function storedLaneIds(
  env: Pick<Env, "AQUILLA_PG">,
  projectId: string,
  userId: number,
  lanes: readonly LaneIdentity[],
): Promise<{ any: boolean; ids: string[] }> {
  const rows = await env.AQUILLA_PG.prepare(
    "SELECT value FROM project_member_scopes WHERE project_id = ? AND user_id = ? AND kind = 'lane' ORDER BY value",
  )
    .bind(projectId, userId)
    .all<{ value: string }>()
  const raw = (rows.results ?? []).map((r) => r.value)
  const real = raw.filter((value) => value !== NO_LANE_SCOPE)
  return {
    any: raw.length > 0,
    ids: lanes.length === 0 ? real : laneScopeIdsForStorage(real, lanes).laneIds,
  }
}

/**
 * The lanes a lane-limited caller holds on a project, or null when the caller
 * holds every lane (Maintainer and above, or no lane scope rows).
 */
export async function lanesHeldByLimitedCaller(
  env: Pick<Env, "AQUILLA_PG">,
  projectId: string,
  caller: { id: number; level: number },
): Promise<string[] | null> {
  if (caller.level >= ROLE.MAINTAINER) return null
  const lanes = await loadTargetLaneIdentities(env.AQUILLA_PG, projectId)
  const held = await storedLaneIds(env, projectId, caller.id, lanes)
  return held.any ? held.ids : null
}

export async function boundLaneChoiceToCaller(
  env: Pick<Env, "AQUILLA_PG">,
  projectId: string,
  caller: { id: number; level: number },
  /** The existing direct member being changed; null for a new member or an invite. */
  existingMemberId: number | null,
  choice: Extract<ExplicitLaneChoice, { ok: true }>,
): Promise<ExplicitLaneChoice> {
  const held = await lanesHeldByLimitedCaller(env, projectId, caller)
  if (held == null) return choice
  const allowed = new Set(held)
  const lanes = await loadTargetLaneIdentities(env.AQUILLA_PG, projectId)
  const existing =
    existingMemberId == null ? null : await storedLaneIds(env, projectId, existingMemberId, lanes)
  // No lane rows on an existing member is how "every lane" is stored.
  const hasEveryLane = existing != null && !existing.any
  const kept = (existing?.ids ?? []).filter((id) => !allowed.has(id))
  const stored = (ids: string[]): ExplicitLaneChoice => ({
    ok: true,
    kind: "lanes",
    laneIds: ids.length > 0 ? [...new Set(ids)] : [NO_LANE_SCOPE],
  })

  if (choice.kind === "lanes") {
    const requested = choice.laneIds.filter((id) => id !== NO_LANE_SCOPE)
    const already = new Set(existing?.ids ?? [])
    const novel = requested.filter((id) => !allowed.has(id) && !already.has(id))
    if (novel.length > 0) {
      return { ok: false, code: LANE_NOT_HELD, error: "You can only grant lanes you hold.", unmatched: novel }
    }
    if (hasEveryLane) {
      return {
        ok: false,
        code: LANE_NOT_HELD,
        error: "You cannot change lanes for someone who already has every lane.",
      }
    }
    return stored([...requested.filter((id) => allowed.has(id)), ...kept])
  }
  // A role change that names no lanes leaves the person's lanes alone.
  if (choice.kind === "skip" && existing != null) return choice
  // "Every lane", the lead snapshot, or a fresh add on a project whose current
  // lanes the caller cannot see: every lane the CALLER holds.
  if (hasEveryLane) return { ok: true, kind: "skip" }
  return stored([...held, ...kept])
}
