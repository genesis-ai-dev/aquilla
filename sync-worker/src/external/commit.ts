// POST /api/v1/external/projects/:projectId/changesets/:id/commit
//
// The one commit pipeline for both autonomy modes (AQU-533 §3):
//   staged? → expiry → (ask: consume one-time confirmation | act: proceed)
//   → re-check preconditions (plan_stale on drift) → compile commands into
//   target.cell.commit events → route through the /events perimeter via an
//   internal minted token → stamp provenance → write receipt → committed.
//
// Idempotent: a committed changeset returns its stored receipt without
// re-applying. Ask-mode confirmations are consumed exactly once.

import { credentialAllowsOrganization } from '../../../db/shared/api-credentials'
import { ExternalError, errorResponse, toErrorResponse } from './errors'
import {
  cellKey,
  isStructureCommandKind,
  laneCellKey,
  commandsContainAssignmentEvents,
  requiredRoleForCommand,
  type CreateOrgCommand,
  type CreateProjectCommand,
  type EmitEventsCommand,
  type LinkMediaCommand,
  type PatchSettingsCommand,
  type PlanImportCommand,
  type ProjectLifecycleCommand,
  type RegenerateBriefSummaryCommand,
  type PatchOrthographyExceptionsCommand,
  type SetBriefCommand,
  type SetTranslationCommand,
  type StructureCommand,
  type UpdateProjectSettingsCommand,
} from './commands'
import { changedPolicyKeys, commitPatchSettings } from './commands-patch-settings'
import {
  commitMembership,
  isMembershipCommand,
  type MembershipCommand,
} from './commands-membership'
import { commitProjectLifecycle, isProjectLifecycleCommand } from './commands-project-lifecycle'
import { commitPatchOrthographyExceptions } from './commands-orthography-exceptions'
import { commitSetBrief } from './commands-set-brief'
import { commitRegenerateBriefSummary } from './commands-regenerate-brief'
import { commitProjectSetup } from './commit-project-setup'
import type { ProjectSetupCommand } from './commands-project-setup'
import { isOrgMemberCommand, type OrgMemberCommand } from './commands-org-members'
import { commitOrgMember } from './org-members-engine'
import { commitMemoryCommand, isMemoryCommand } from './commands-memory'
import { commitStyleRuleCommand, isStyleRuleCommand } from './commands-style-rules'
import { isKnowledgeDocCommand } from './commands-knowledge-doc'
import { commitKnowledgeDocCommand } from './knowledge-doc-engine'
import { commitEmitEvents } from './emit-events-engine'
import { commitCellFields } from './cell-fields-engine'
import { isCellFieldCommand, type CellFieldCommand } from './commands-cell-fields'
import { commitStructure } from './structure-engine'
import {
  buildProvenance,
  markChangesetStale,
  receiptOnlyGates,
  stampProvenance,
  writeCommittedReceipt,
  type EventsWriteResponse,
} from './commit-gates'
import { changesetAuthorityDenied } from './authority'
import { resolveCellStates, resolveHumanOwnedCells, type CellPrecondition, type CellState } from './preconditions'
import { SESSION_CREDENTIAL_ID } from './session-routes'
import { isPlanSatisfied } from './supersede'
import { resolveSupersedeState } from './supersede-state'
import { compilePlanImport } from './import-manifest'
import { linkMediaTelemetry, reviewTelemetryAllowed, sendReviewTelemetry, telemetrySourceFor } from './review-telemetry'
import { locateEvents, locateRejections, rejectedWarnings } from './rejected-warnings'
import { loadChangeset } from './store'
import { SOURCE_ARTIFACT_FORMATS } from '../../../shared/import-contract'
import { assertCredentialMayWrite, assertCredentialScope, mintInternalSyncToken } from './token-bridge'
import { uuidv7 } from './uuid'
import { audioObjectKey } from '../audio'
import { handleEventsWriteRequest, recomputeFileCountersAfterPartialCommit } from '../events/route'
import { handleRevisionsRequest, type RevisionsRouteEnv } from '../events/revisions-route'
import {
  contentHashOf,
  optionsHash as revisionOptionsHash,
  type RevisionUnitInput,
} from '../../../db/shared/file-revision'
import { artifactBindingConflictColumn, laneIdResolveSql } from '../events/lane-id-sql'
import { ROLE } from '../events/role-policy'
import { resolveAssignmentAuthority } from '../events/assignment-authority'
import type { RawEvent } from '../events/types'
import type {
  ChangesetReceipt,
  ChangesetWarning,
  ExternalEnv,
  PlannedEventIds,
  ProvenanceChannel,
  ReceiptOnlyReceipt,
  StoredChangeset,
} from './types'
import { validateApiCredentialRequest, type ApiCredentialContext } from '../../../db/shared/api-credentials'
import { resolveProjectRoleShared } from '../../../db/shared/project-roles'
import { resolveCallerProjectRoleForGate } from './support-access'
import {
  createProjectShared,
  loadProjectSettings,
  updateProjectSettingsShared,
} from '../../../db/shared/projects'
import { stampStoredLaneId } from './external-lane'
import { createOrgShared, findRecentOrgByCreator } from '../../../db/shared/orgs'
import { enforceRateLimit, userRateLimitIdentifier } from '../../../db/shared/rate-limit'

/** Provenance channel for a PAT commit request. MCP-originated commits arrive
 *  via a synthetic in-process Request carrying `x-aquilla-channel: mcp`
 *  (mcp-handlers.ts); everything else is a direct REST call. Only these two
 *  values are accepted — an unknown/absent header defaults to 'rest'. 'app' is
 *  never header-derived: only the session routes pass it, as a code parameter. */
function readChannel(request: Request): ProvenanceChannel {
  return request.headers.get('x-aquilla-channel') === 'mcp' ? 'mcp' : 'rest'
}

/** Who is committing, under which ownership rule, on which channel (AQU-926).
 *  'credential' = PAT rule (the credential that staged the changeset);
 *  'project-floor' = session rule (P1 §2.3: any human whose LIVE project role
 *  meets the plan's required floor, not only its creator). */
export interface CommitCaller {
  cred: ApiCredentialContext
  ownership: 'credential' | 'project-floor'
  channel: ProvenanceChannel
}

// [Pen test] API security & data exposure (2026-08-20): unlimited like
// prepare — a leaked/malicious PAT could otherwise commit changesets
// (real writes) without bound. Kept generous per credential/15min so a
// legitimate agent applying a plan every few seconds never trips it.
const COMMIT_MAX_PER_USER = 300

/** PAT-authenticated entrypoint (REST + the MCP adapter's synthetic request). */
export async function handleCommit(
  request: Request,
  env: ExternalEnv,
  projectId: string,
  id: string,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  if (!env.AQUILLA_PG) return errorResponse('job_failed', 'AQUILLA_PG not configured')
  const db = env.AQUILLA_PG

  const cred = await validateApiCredentialRequest(db, request)
  if (!cred) return errorResponse('permission_denied', 'invalid or missing API credential')

  // AQU-1843: atomic, keyed on the credential's owner (a second PAT must not
  // buy a second budget), and FAIL CLOSED — applying a changeset writes to the
  // event log, so a limiter outage must not leave that uncapped.
  const commitLimit = await enforceRateLimit(db, {
    kind: 'external_commit',
    identifier: userRateLimitIdentifier(cred.userId),
    limit: COMMIT_MAX_PER_USER,
    failMode: 'closed',
  })
  if (!commitLimit.allowed) {
    return errorResponse('rate_limited', 'changeset commit rate limit exceeded, slow down')
  }

  return commitChangesetCore(
    request,
    env,
    projectId,
    id,
    { cred, ownership: 'credential', channel: readChannel(request) },
    ctx,
  )
}

/**
 * Post-auth commit core, shared by the PAT entrypoint and the session-token
 * routes. Everything below the ownership gate is identical for both surfaces —
 * one pipeline, one state machine, one provenance shape.
 */
export async function commitChangesetCore(
  request: Request,
  env: ExternalEnv,
  projectId: string,
  id: string,
  caller: CommitCaller,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<Response> {
  if (!env.AQUILLA_PG) return errorResponse('job_failed', 'AQUILLA_PG not configured')
  const db = env.AQUILLA_PG
  const { cred, channel } = caller

  // AQU-1242: a read-only credential cannot apply a plan. Unreachable in the
  // normal course — prepare refused the staging too — but a changeset can also
  // be committed by a DIFFERENT caller than the one that staged it (the
  // session/delegated-approval path), so the access ceiling is asserted against
  // whoever is committing, not only against whoever staged.
  try {
    assertCredentialMayWrite(cred, 'commit a changeset')
  } catch (err) {
    return toErrorResponse(err)
  }

  const cs = await loadChangeset(db, projectId, id)
  if (!cs) return errorResponse('not_found', `changeset ${id} not found`)

  // Ownership: a PAT changeset is committed by the credential that staged it
  // (frozen external rule). A session commit is gated on the plan's required
  // role floor (P1 §2.3) — delegated approval, so a lead can clear a
  // teammate's inbox, and a user can still drive their own PAT-staged
  // changeset from the app. Confirmations still key on the changeset's own
  // credential_id, so widening WHO approves never widens WHETHER approval is
  // required.
  if (caller.ownership === 'credential') {
    if (cred.credentialId !== cs.credentialId) {
      return errorResponse('permission_denied', 'credential did not create this changeset')
    }
  } else {
    const denied = await changesetAuthorityDenied(db, cs, cred)
    if (denied) return denied
  }

  // AQU-1529: enforce the live OAuth ceiling before returning receipts or
  // claiming a staged plan. Pre-creation plans use their command's org scope.
  if (cred.orgIds !== undefined) {
    try {
      for (const command of cs.commands) {
        if (command.kind === 'CreateOrg') {
          throw new ExternalError('scope_denied', 'organization grant cannot create another organization')
        }
        if (command.kind === 'CreateProject' || isOrgMemberCommand(command)) {
          if (!credentialAllowsOrganization(cred, String(command.orgId))) {
            throw new ExternalError('scope_denied', 'organization is outside the credential scope')
          }
        } else {
          await assertCredentialScope(db, cred, projectId)
        }
      }
    } catch (err) {
      return toErrorResponse(err)
    }
  }

  // ── Status gate ──────────────────────────────────────────────────────────
  if (cs.status === 'committed') {
    // Idempotent: return the stored receipt, do NOT re-apply.
    return Response.json({ receipt: cs.receipt })
  }
  if (cs.status === 'discarded') {
    return errorResponse('validation_failed', 'changeset was discarded')
  }
  if (cs.status === 'expired') {
    return errorResponse('validation_failed', 'changeset has expired')
  }
  if (cs.status === 'stale') {
    return errorResponse('plan_stale', 'changeset is stale — prepare a new plan', { status: 'stale' })
  }
  // P1 §3.2: superseded is terminal like stale, and shares the FROZEN wire code
  // (plan_stale). Only the stored status and the details discriminator differ,
  // so a client can tell "already done by hand" from "the plan no longer
  // describes reality" without a new error code.
  if (cs.status === 'superseded') {
    return errorResponse(
      'plan_stale',
      'changeset was superseded — its intended end-state already exists',
      { status: 'superseded' },
    )
  }
  // status is 'staged' (first attempt) or 'committing' (crash-retry, W1-B §4)
  // from here.

  // ── W2-A: receipt-only project-lifecycle commands take their own path ──────
  // These apply a plain row write (not events), so the generic per-command
  // project-role precheck below (which resolves a role against cs.projectId)
  // does not fit: CreateProject's target project does not exist yet (its gate is
  // org-level), and UpdateProjectSettings needs the MAINTAINER floor. Each
  // handler runs its own live-role re-check + the shared staged→committing gates.
  const createProjectCmd = cs.commands.find(
    (c): c is CreateProjectCommand => c.kind === 'CreateProject',
  )
  if (createProjectCmd) {
    return commitCreateProject(db, cred, cs, createProjectCmd, channel)
  }
  // CreateOrg (AQU-1221): receipt-only like CreateProject, and likewise gated
  // on the credential's scope rather than any project role — the changeset's
  // project id is a filing placeholder that never resolves to a row.
  const createOrgCmd = cs.commands.find((c): c is CreateOrgCommand => c.kind === 'CreateOrg')
  if (createOrgCmd) {
    return commitCreateOrg(db, cred, cs, createOrgCmd, channel)
  }
  const updateSettingsCmd = cs.commands.find(
    (c): c is UpdateProjectSettingsCommand => c.kind === 'UpdateProjectSettings',
  )
  if (updateSettingsCmd) {
    return commitUpdateProjectSettings(db, cred, cs, updateSettingsCmd, channel)
  }
  // AQU-926 PatchSettings: receipt-only like UpdateProjectSettings, with its
  // own dynamic per-key floors — its module re-runs the full guard sequence.
  const patchSettingsCmd = cs.commands.find(
    (c): c is PatchSettingsCommand => c.kind === 'PatchSettings',
  )
  if (patchSettingsCmd) {
    return commitPatchSettings(db, cred, cs, patchSettingsCmd, channel)
  }
  // AQU-1185 membership: receipt-only, all-or-nothing, and its module re-runs
  // the MAINTAINER floor plus the grant/target caps against the LIVE role graph
  // before it writes a single row.
  const membershipCmds = cs.commands.filter((c): c is MembershipCommand =>
    isMembershipCommand(c),
  )
  if (membershipCmds.length > 0) {
    return commitMembership(db, env, cred, cs, membershipCmds, channel, ctx)
  }
  // AQU-1182 project lifecycle: receipt-only like the above, with archived-
  // tolerant role resolution (the generic precheck below denies every archived
  // project, which would make UnarchiveProject uncommittable) and its own
  // per-kind UI floor. Its module re-runs the full guard sequence.
  const lifecycleCmd = cs.commands.find(
    (c): c is ProjectLifecycleCommand => isProjectLifecycleCommand(c),
  )
  if (lifecycleCmd) {
    return commitProjectLifecycle(db, env, cred, cs, lifecycleCmd, channel, ctx)
  }
  // AQU-2642 PatchOrthographyExceptions: receipt-only — merges its add/remove
  // ops into the THEN-CURRENT exception list and writes the languageProfile key
  // back under the version guard, so a concurrent entry is never clobbered.
  const orthographyExceptionsCmd = cs.commands.find(
    (c): c is PatchOrthographyExceptionsCommand => c.kind === 'PatchOrthographyExceptions',
  )
  if (orthographyExceptionsCmd) {
    return commitPatchOrthographyExceptions(db, cred, cs, orthographyExceptionsCmd, channel)
  }
  // AQU-1227 SetBrief: receipt-only — merges its patch into the live brief and
  // writes it back as the translationBrief settings key.
  const setBriefCmd = cs.commands.find((c): c is SetBriefCommand => c.kind === 'SetBrief')
  if (setBriefCmd) {
    return commitSetBrief(db, env, cred, cs, setBriefCmd, channel)
  }
  // AQU-1282 RegenerateBriefSummary: receipt-only — renders the L1 through
  // auth-worker and writes it into the same translationBrief key.
  const regenBriefCmd = cs.commands.find(
    (c): c is RegenerateBriefSummaryCommand => c.kind === 'RegenerateBriefSummary',
  )
  if (regenBriefCmd) {
    return commitRegenerateBriefSummary(db, env, cred, cs, regenBriefCmd, channel)
  }
  // AQU-1294 ProjectSetup: the composite plan. Its module re-runs the live
  // authorization, consumes the approval once, and walks the step ledger —
  // persisting each step's status so a retry resumes rather than re-applies.
  const projectSetupCmd = cs.commands.find(
    (c): c is ProjectSetupCommand => c.kind === 'ProjectSetup',
  )
  if (projectSetupCmd) {
    return commitProjectSetup(request, env, db, cred, cs, projectSetupCmd, channel, ctx)
  }
  // AQU-1235 org membership: receipt-only with an ORG-level gate, so like
  // CreateProject it must run before the project-role precheck below.
  const orgMemberCmd = cs.commands.find((c): c is OrgMemberCommand => isOrgMemberCommand(c))
  if (orgMemberCmd) {
    return commitOrgMember(db, cred, cs, orgMemberCmd, channel)
  }

  // AQU-1228 Living Memory writes: receipt-only, with their own floors and the
  // human-edited guard — the module re-runs the full guard sequence.
  const memoryCmd = cs.commands.find(isMemoryCommand)
  if (memoryCmd) {
    return commitMemoryCommand(db, cred, cs, memoryCmd, channel)
  }

  // AQU-2195 ReviewStyleRules: receipt-only; re-checks both role gates live.
  const styleRuleCmd = cs.commands.find(isStyleRuleCommand)
  if (styleRuleCmd) {
    return commitStyleRuleCommand(db, cred, cs, styleRuleCmd, channel)
  }

  // AQU-2968 AddKnowledgeDocument: receipt-only; re-checks its MAINTAINER floor.
  const knowledgeDocCmd = cs.commands.find(isKnowledgeDocCommand)
  if (knowledgeDocCmd) {
    return commitKnowledgeDocCommand(db, env, cred, cs, knowledgeDocCmd, channel)
  }

  // ── Live role/membership precheck (§2) ────────────────────────────────────
  // Resolve the caller's CURRENT role and require the floor of the command kinds
  // being committed. The /events perimeter re-checks per-event roles as the
  // backstop, but resolving here first means a member removed after prepare is
  // denied cleanly (permission_denied) instead of half-applying at the perimeter.
  // Runs for a crash-retry too — a member removed mid-commit is still stopped.
  const assignmentMinRole = commandsContainAssignmentEvents(cs.commands)
    ? (await resolveAssignmentAuthority(db, projectId)).minRole
    : undefined
  const requiredRole = Math.max(
    ...cs.commands.map((command) => requiredRoleForCommand(command, assignmentMinRole)),
  )
  // AQU-2504: support access tried last (see prepare's note). `viaSupportAccess`
  // is carried from here into every provenance envelope this commit stamps, so
  // the org's own members can see a platform admin made the change.
  const resolvedRole = await resolveCallerProjectRoleForGate(
    db,
    cred,
    projectId,
    'changeset commit',
    resolveProjectRoleShared,
  )
  if (!resolvedRole || resolvedRole.level < requiredRole) {
    return errorResponse('permission_denied', 'insufficient project role to commit this changeset')
  }
  const viaSupportAccess = resolvedRole.viaSupportAccess

  // ── First-attempt gates (staged only) ─────────────────────────────────────
  // Expiry, one-time ask-mode approval, and precondition drift are checked ONCE,
  // on the first commit attempt. A crash-retry (status='committing') skips them:
  //   • expiry — the plan is already mid-apply; blocking would strand partially
  //     applied events;
  //   • confirmation — already consumed on the first attempt; re-consuming would
  //     wrongly demand a second approval (the id was persisted at the flip below);
  //   • drift — our OWN partial apply legitimately moved the head, so a re-check
  //     would false-positive; the stored ids + /events idempotency make the
  //     re-apply safe regardless.
  let confirmationId: string | null = cs.confirmationId ?? null
  let liveStates: Map<string, CellState> | null = null
  const guarded = cs.credentialId === SESSION_CREDENTIAL_ID
    ? []
    : cs.commands.filter((c): c is SetTranslationCommand => c.kind === 'SetTranslation' && !c.overwriteHuman)
  if (cs.status === 'staged') {
    // Expiry.
    if (new Date(cs.expiresAt).getTime() < Date.now()) {
      await db
        .prepare(`UPDATE changesets SET status = 'expired' WHERE id = ? AND status IN ('staged','committing')`)
        .bind(id)
        .run()
      return errorResponse('validation_failed', 'changeset has expired')
    }

    // Re-check preconditions against the live projection BEFORE we take the
    // commit or touch the confirmation — a drifted plan must be rejected without
    // burning the approval.
    liveStates = await resolveCellStates(db, projectId, cs.preconditions, env.SNAPSHOTS)
    const drift: { fileId: string; cellId: string }[] = []
    for (const pre of cs.preconditions) {
      const s = liveStates.get(laneCellKey(pre.fileId, pre.cellId, pre.laneId))
      const liveHead = s?.targetHeadEventId ?? null
      const liveSource = s?.sourceEventId ?? null
      if (liveHead !== pre.targetHeadEventId || liveSource !== pre.sourceEventId) {
        drift.push({ fileId: pre.fileId, cellId: pre.cellId })
      }
    }
    if (drift.length > 0) {
      // P1 §3.2: drift is not automatically decay. Ask the deterministic
      // predicate whether the plan's end-state ALREADY holds — a human who did
      // the work by hand leaves a HEALTHY outcome (superseded), not a stale
      // plan. The predicate is biased to false, so anything it cannot check
      // cleanly still lands as stale. The wire code stays plan_stale in both
      // cases (the external error contract is frozen); the stored status and
      // the details discriminator are what differ.
      const live = await resolveSupersedeState(db, projectId, cs.commands, cred.username)
      const superseded = isPlanSatisfied(cs.commands, live)
      await db
        .prepare(
          `UPDATE changesets SET status = ? WHERE id = ? AND status IN ('staged','committing')`,
        )
        .bind(superseded ? 'superseded' : 'stale', id)
        .run()
      return errorResponse(
        'plan_stale',
        superseded
          ? 'plan already satisfied — its end-state exists in live state'
          : 'project state changed since prepare',
        { drift, status: superseded ? 'superseded' : 'stale' },
      )
    }

    // A validation does not move the chain head, so the drift check above misses
    // a person approving a cell after prepare. Once writing has started the plan
    // may be partly applied, so such cells are skipped one by one below.
    if (guarded.length > 0) {
      const owned = await resolveHumanOwnedCells(db, projectId, guarded)
      const humanOwned = guarded
        .filter((c) => owned.has(laneCellKey(c.fileId, c.cellId, c.laneId)))
        .map((c) => ({ fileId: c.fileId, cellId: c.cellId }))
      if (humanOwned.length > 0) {
        await markChangesetStale(db, id)
        return errorResponse(
          'plan_stale',
          'Nothing was changed. A person now owns some of these translations. ' +
            'Prepare the change again to skip them.',
          { humanOwned, status: 'stale' },
        )
      }
    }

    // races-F1 (burn-without-apply): flip to 'committing' FIRST — this guarded
    // UPDATE is the mutual-exclusion gate (only one concurrent committer wins the
    // staged→committing race). We consume the one-time confirmation ONLY AFTER we
    // own the commit, so a losing/aborted attempt can never burn an approval that
    // then goes unapplied.
    //
    // Ordering rationale over a single consume+flip transaction: the pg shim's
    // batch() is atomic but cannot thread the consume's RETURNING id into the
    // flip's bind, and a 0-row UPDATE is not a batch error (so a lost flip
    // wouldn't roll back the consume). Flip-then-consume is provably safe with a
    // narrow, benign crash window: if we crash AFTER the flip but before/around
    // the consume, the retry re-enters via the 'committing' gate below (which
    // skips consume) and applies idempotently — confirmation_id is simply absent
    // from provenance (not a second-approval demand, not a burn).
    const flip = await db
      .prepare(
        `UPDATE changesets SET status = 'committing'
           WHERE id = ? AND status = 'staged'`,
      )
      .bind(id)
      .run()
    // A 0-row result means a CONCURRENT commit already won the race. Do NOT
    // proceed to apply, and do NOT consume the confirmation (it stays intact for
    // the winner). Re-load: if the winner committed, return its receipt
    // (idempotent); otherwise it is still mid-apply — refuse rather than double-apply.
    if ((flip.meta?.changes ?? 0) === 0) {
      const fresh = await loadChangeset(db, projectId, id)
      if (fresh?.status === 'committed') return Response.json({ receipt: fresh.receipt })
      return errorResponse('conflict', 'commit already in progress')
    }

    // We own the commit. Now consume the ask-mode one-time confirmation.
    if (cs.autonomyMode === 'ask') {
      const consumed = await db
        .prepare(
          `UPDATE changeset_confirmations SET consumed_at = now()
             WHERE changeset_id = ? AND credential_id = ? AND digest = ?
               AND consumed_at IS NULL AND expires_at > now()
           RETURNING id`,
        )
        .bind(id, cs.credentialId, cs.digest)
        .first<{ id: string }>()
      if (!consumed) {
        // No valid approval — RELEASE the commit back to 'staged' so a fresh
        // approval + retry can proceed. Nothing was burned; the changeset is
        // recoverable (races-F1: never strand it in 'committing').
        await db
          .prepare(`UPDATE changesets SET status = 'staged' WHERE id = ? AND status = 'committing'`)
          .bind(id)
          .run()
        return errorResponse(
          'confirmation_required',
          'ask-mode changeset requires a valid, unconsumed human approval',
        )
      }
      confirmationId = consumed.id
    }

    // Persist the consumed confirmation id so a crash-retry (status='committing')
    // rebuilds provenance without a second approval. Guarded on 'committing'.
    await db
      .prepare(`UPDATE changesets SET confirmation_id = ? WHERE id = ? AND status = 'committing'`)
      .bind(confirmationId, id)
      .run()
  }

  // ── Cell-structure commands take their own compile/commit path (AQU-1234) ─
  // The shared gates above handled expiry, the ask confirmation, and the flip;
  // the engine re-checks its OWN pins (the chain heads it will use as parent
  // ids) rather than the shared precondition list — see structure-engine.ts.
  const structure = cs.commands.find(
    (c): c is StructureCommand => isStructureCommandKind(c.kind),
  )
  if (structure) {
    return commitStructure(
      request, env, db, cred, cs, structure, confirmationId, channel,
      cs.status === 'staged', ctx, viaSupportAccess,
    )
  }

  // ── PlanImport takes its own compile/commit path ──────────────────────────
  const planImport = cs.commands.find(
    (c): c is PlanImportCommand => c.kind === 'PlanImport',
  )
  if (planImport) {
    return commitPlanImport(request, env, db, cred, cs, planImport, confirmationId, channel, ctx, viaSupportAccess)
  }

  // ── LinkMedia takes its own compile/commit path ───────────────────────────
  const linkMedia = cs.commands.filter(
    (c): c is LinkMediaCommand => c.kind === 'LinkMedia',
  )
  if (linkMedia.length > 0) {
    return commitLinkMedia(request, env, db, cred, cs, linkMedia, confirmationId, channel, ctx, viaSupportAccess)
  }

  // ── EmitEvents takes its own compile/commit path (AQU-926) ────────────────
  // The shared gates above already re-checked expiry, the ask confirmation,
  // and head-pin drift over its stored preconditions; the engine adds the
  // existence re-checks and the generic event compile.
  const emitEvents = cs.commands.find(
    (c): c is EmitEventsCommand => c.kind === 'EmitEvents',
  )
  if (emitEvents) {
    return commitEmitEvents(
      request, env, db, cred, cs, emitEvents, confirmationId, channel,
      cs.status === 'staged', ctx, viaSupportAccess,
    )
  }

  // ── AQU-1183 cell-field commands take their own compile/commit path ───────
  // The shared gates above already re-checked expiry, the ask confirmation, and
  // drift over the stored preconditions — which for this family pin the SOURCE
  // chain head every source-side write chains on. The engine adds the existence
  // re-checks and the compile.
  const cellFields: CellFieldCommand[] = cs.commands.filter(isCellFieldCommand)
  if (cellFields.length > 0) {
    return commitCellFields(
      request, env, db, cred, cs, cellFields, confirmationId, channel,
      cs.status === 'staged', ctx, viaSupportAccess,
    )
  }

  // ── Compile commands → target.cell.commit events, grouped by file ─────────
  // Past the PlanImport branch every remaining command is a SetTranslation.
  const commandByCell = new Map<string, SetTranslationCommand>()
  for (const c of cs.commands) {
    if (c.kind !== 'SetTranslation') continue
    commandByCell.set(laneCellKey(c.fileId, c.cellId, c.laneId), c)
  }

  // W1-B: consume the event ids minted at prepare, so a crash-retry re-posts
  // identical ids (deduped by the /events layer). The ledger is a list; rebuild
  // the cellKey lookup in memory (its NUL separator is fine as a Map key, unlike
  // a jsonb object key). Fall back to minting for changesets staged before the
  // planned-id ledger existed (backward compat).
  const plannedSet = new Map(
    (cs.plannedIds?.setTranslation ?? []).map((p) => [laneCellKey(p.fileId, p.cellId, p.laneId), p.eventId]),
  )
  // A current plan stores lanes.id. An older staged plan may still store a
  // tag; stampStoredLaneId writes that tag as targetLang and does not alias it.
  // AQU-2459 Phase B: on a crash-retry (status='committing'), the staged drift
  // gate above was skipped; hydrate virtual source content hashes if needed so
  // re-posted target.cell.commit events still pin sourceContentHash.
  const ownedWarnings: ChangesetWarning[] = []
  if (liveStates === null && env.SNAPSHOTS && cs.preconditions.length > 0) {
    liveStates = await resolveCellStates(db, projectId, cs.preconditions, env.SNAPSHOTS)
  }
  const laneRows = (await loadProjectSettings(db, projectId)).lanes ?? []
  const eventsByFile = new Map<string, RawEvent<'target.cell.commit'>[]>()
  const allEventIds: string[] = []
  /** Events that must not replace a person's text, by event id. */
  const guardedPins = new Map<string, CellPrecondition>()
  const clientTs = Date.now()
  for (const pre of cs.preconditions) {
    const preKey = laneCellKey(pre.fileId, pre.cellId, pre.laneId)
    const cmd = commandByCell.get(preKey)
    if (!cmd) continue
    const laneStamp = stampStoredLaneId(cmd.laneId, laneRows)
    const sourceContentHash = liveStates?.get(preKey)?.sourceContentHash ?? null
    const effectiveAiDraft =
      cmd.aiDraft ??
      (cmd.externalAiDraft
        ? {
            model: cmd.externalAiDraft.model,
            provider: cmd.externalAiDraft.provider ?? 'external-agent',
            promptVersion: 'external-agent-v1',
            exampleIds: [] as string[],
            generatedAt: clientTs,
            mode: 'agent' as const,
            projectState: {
              sourceLanguage: '',
              targetLanguage: '',
              approvedExampleCount: 0,
            },
          }
        : undefined)
    const ev: RawEvent<'target.cell.commit'> = {
      id: plannedSet.get(preKey) ?? uuidv7(),
      schemaVersion: 1,
      kind: 'target.cell.commit',
      projectId,
      fileId: pre.fileId,
      cellId: pre.cellId,
      parentId: pre.targetHeadEventId,
      author: cred.username,
      payload: {
        value: cmd.value,
        ...(cmd.valueHtml !== undefined ? { valueHtml: cmd.valueHtml } : {}),
        // targetLang is the frozen event key (the lane's legacy_tag). laneId
        // is lanes.id so resolveEventLane agrees.
        ...laneStamp,
        // AQU-1186: DraftCells or strictly validated externalAiDraft stamps
        // `ai_suggestion` + `ai_draft` so the cell lands as `ai_drafted` awaiting
        // human review. Only the server sets `ai_suggestion` / `ai_draft`.
        ...(effectiveAiDraft ? { ai_suggestion: true as const, ai_draft: effectiveAiDraft } : {}),
        // AQU-1673: an "import as proposals" staging carries the uploaded
        // file's name, so the approved commit records that this text was
        // imported rather than typed or AI-drafted. Note it does NOT set
        // `ai_suggestion` — imported text is a human translation from
        // elsewhere, so the cell must not land as a pending AI draft.
        ...(cmd.importOrigin ? { imported_origin: cmd.importOrigin } : {}),
        sourceEventId: pre.sourceEventId,
        ...(sourceContentHash ? { sourceContentHash } : {}),
      },
      clientTs,
    }
    allEventIds.push(ev.id)
    if (guarded.length > 0 && !cmd.overwriteHuman) guardedPins.set(ev.id, pre)
    const list = eventsByFile.get(pre.fileId)
    if (list) list.push(ev)
    else eventsByFile.set(pre.fileId, [ev])
  }

  // ── Route each file's events through the /events perimeter ────────────────
  // AQU-1852: CHUNKED, like the PlanImport and EmitEvents paths. The perimeter
  // refuses a POST carrying more than its own MAX_EVENTS_PER_REQUEST (500) with
  // a 413, so posting a whole file in one request made every changeset above
  // that cap fail at apply — and because the refusal body is `{ error }` with no
  // `accepted` key, reading it threw and left the changeset stranded in
  // `committing`, where each retry repeated the same failure.
  const acceptedIds = new Set<string>()
  const rejected: { id: string; status: number; reason: string }[] = []
  const staleFromPerimeter: string[] = []
  const staleSource: string[] = []

  for (const [fileId, events] of eventsByFile) {
    // AQU-1852: RE-MINT as the apply runs. The internal sync token lives 300s,
    // and a whole-book apply posts multiple chunks — so one token minted up
    // front expires mid-apply, the perimeter rejects every remaining event with
    // "token expired", and the changeset still closed as `committed` carrying
    // only the events that beat the clock. Silent tail loss on the largest
    // plans, which is exactly where it is least likely to be noticed. Each
    // mint re-checks the credential's scope and the owner's LIVE role, so
    // refreshing tightens the gate rather than bypassing it.
    let token = ''
    let tokenMintedAt = 0
    let fileAcceptedCount = 0
    for (let i = 0; i < events.length; i += SET_TRANSLATION_EVENTS_CHUNK) {
      const isLastChunk = i + SET_TRANSLATION_EVENTS_CHUNK >= events.length
      if (Date.now() - tokenMintedAt >= INTERNAL_TOKEN_REFRESH_MS) {
        try {
          token = await mintInternalSyncToken(env, db, cred, projectId, fileId)
          tokenMintedAt = Date.now()
        } catch (err) {
          // A mint that fails partway (membership revoked mid-apply) must not
          // strand the changeset either — record what landed, then surface it.
          if (fileAcceptedCount > 0) {
            await recomputeFileCountersAfterPartialCommit(env, projectId, fileId, ctx)
          }
          const applied = allEventIds.filter((eid) => acceptedIds.has(eid))
          await stampProvenance(db, buildProvenance(request, cs, confirmationId, channel, viaSupportAccess), applied)
          await recordPartialApply(db, id, applied, [...cs.summary.warnings, ...ownedWarnings], 'could not refresh the internal write token')
          return toErrorResponse(err)
        }
      }
      // A large plan takes many posts, and a retry skips the staged gate above,
      // so ownership is read again before each post. This narrows the race, it
      // does not close it: an approval that lands between this read and the
      // write below moves no chain head, so nothing refuses the write.
      const planned = events.slice(i, i + SET_TRANSLATION_EVENTS_CHUNK)
      const newlyOwned = await findNewlyOwned(
        db, projectId, planned.flatMap((e) => guardedPins.get(e.id) ?? []),
      )
      const chunk = planned.filter((e) => {
        const pin = guardedPins.get(e.id)
        return !pin || !newlyOwned.has(pin)
      })
      for (const pin of newlyOwned) {
        ownedWarnings.push({
          code: 'human_owned',
          fileId: pin.fileId,
          cellId: pin.cellId,
          message: 'A person approved this translation before the change was applied, so it was skipped.',
        })
      }
      if (chunk.length === 0) {
        // The last post normally settles the counters earlier posts deferred.
        if (isLastChunk && fileAcceptedCount > 0) {
          await recomputeFileCountersAfterPartialCommit(env, projectId, fileId, ctx)
        }
        continue
      }
      const req = new Request('https://internal/events', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: chunk }),
      })
      const res = await handleEventsWriteRequest(req, env, ctx, {
        deferFileRecompute: !isLastChunk,
        provenance: buildProvenance(request, cs, confirmationId, channel, viaSupportAccess),
        ...(isLastChunk && fileAcceptedCount > 0
          ? { extraRecomputeFiles: [{ projectId, fileId }] }
          : {}),
      })
      if (!res) {
        if (fileAcceptedCount > 0) {
          await recomputeFileCountersAfterPartialCommit(env, projectId, fileId, ctx)
        }
        return errorResponse('job_failed', 'events perimeter did not respond')
      }
      const out = (await res.json()) as EventsWriteResponse | { error?: unknown }
      // AQU-1852: a refusal of the WHOLE post (413, 400, …) carries no
      // `accepted` key. Never read it as a write response — record what did
      // apply and stop, so the partial state is visible on the changeset and a
      // retry resumes from it (the stored planned ids keep the re-post
      // idempotent) instead of the apply throwing with nothing written down.
      if (!Array.isArray((out as EventsWriteResponse).accepted)) {
        if (fileAcceptedCount > 0) {
          await recomputeFileCountersAfterPartialCommit(env, projectId, fileId, ctx)
        }
        const reason =
          typeof (out as { error?: unknown }).error === 'string'
            ? (out as { error: string }).error
            : `events perimeter refused the batch (HTTP ${res.status})`
        const applied = allEventIds.filter((eid) => acceptedIds.has(eid))
        await stampProvenance(db, buildProvenance(request, cs, confirmationId, channel, viaSupportAccess), applied)
        await recordPartialApply(db, id, applied, [...cs.summary.warnings, ...ownedWarnings], reason)
        return errorResponse('job_failed', `apply stopped partway: ${reason}`, {
          appliedCount: applied.length,
          totalCount: allEventIds.length,
          retryable: true,
        })
      }
      const write = out as EventsWriteResponse
      fileAcceptedCount += write.accepted.length
      for (const a of write.accepted) acceptedIds.add(a.id)
      for (const r of write.rejected) rejected.push(r)
      for (const s of write.stale ?? []) staleFromPerimeter.push(s.id)
      for (const s of write.staleSource ?? []) staleSource.push(s.id)
    }
  }

  // If nothing applied but the perimeter rejected events, surface the reason.
  // AQU-1571: each refusal names the file and line it was about, the same way
  // the receipt warnings below do when only some events are refused.
  const where = locateEvents([...eventsByFile.values()].flat())
  if (acceptedIds.size === 0 && rejected.length > 0) {
    const anyForbidden = rejected.some((r) => r.status === 403)
    return errorResponse(
      anyForbidden ? 'permission_denied' : 'job_failed',
      'no events were applied',
      { rejected: locateRejections(rejected, where) },
    )
  }

  // ── Stamp the server-verified provenance envelope on applied events ───────
  const provenance = buildProvenance(request, cs, confirmationId, channel, viaSupportAccess)
  const appliedIds = allEventIds.filter((eid) => acceptedIds.has(eid))
  await stampProvenance(db, provenance, appliedIds)

  // ── Receipt ───────────────────────────────────────────────────────────────
  const warnings: ChangesetWarning[] = [...cs.summary.warnings, ...ownedWarnings]
  warnings.push(...rejectedWarnings(rejected, where))
  for (const eid of [...staleFromPerimeter, ...staleSource]) {
    warnings.push({ code: 'stale_pin', fileId: '', cellId: '', message: `event ${eid} landed stale` })
  }

  const committedAt = new Date().toISOString()
  const receipt: ChangesetReceipt = {
    eventIds: appliedIds,
    appliedCount: appliedIds.length,
    staleCount: staleFromPerimeter.length + staleSource.length,
    warnings,
    committedAt,
  }

  await db
    .prepare(
      `UPDATE changesets
          SET status = 'committed', receipt = ?::text::jsonb, confirmation_id = ?, committed_at = now()
        WHERE id = ?`,
    )
    .bind(JSON.stringify(receipt), confirmationId, id)
    .run()

  return Response.json({ receipt })
}

/** The pins whose cell a person owns while its head is still the pinned one: our
 *  event has not landed, so it is the old text the person approved. */
async function findNewlyOwned(
  db: AquillaDb,
  projectId: string,
  pins: readonly CellPrecondition[],
): Promise<Set<CellPrecondition>> {
  if (pins.length === 0) return new Set()
  const owned = await resolveHumanOwnedCells(db, projectId, pins)
  const candidates = pins.filter((p) => owned.has(laneCellKey(p.fileId, p.cellId, p.laneId)))
  const states = await resolveCellStates(db, projectId, candidates)
  return new Set(candidates.filter((p) =>
    states.get(laneCellKey(p.fileId, p.cellId, p.laneId))?.targetHeadEventId === p.targetHeadEventId))
}

/** Events per POST to the /events perimeter for `SetTranslation` commits —
 *  matches `MAX_EVENTS_PER_REQUEST` (500) so bulk target-cell commits send
 *  5× fewer internal requests and coalesce into single multi-row SQL chunks. */
const SET_TRANSLATION_EVENTS_CHUNK = 500

/** Statements per POST to the /events perimeter — mirrors the perimeter's own
 *  BATCH_LIMIT (100), and so is provably under its MAX_EVENTS_PER_REQUEST (500)
 *  refusal. PlanImport can seed thousands of source cells; the new file remains
 *  soft-hidden until every chunk and artifact binding succeeds. */
const EVENTS_POST_CHUNK = 100

/** Re-mint the internal sync token once it is this old (AQU-1852). The token
 *  itself lives 300s (mintInternalSyncToken); refreshing at 120s leaves ample
 *  headroom for the chunk in flight, so no POST in a long apply can arrive with
 *  an expired token and be rejected after the plan was already approved. */
const INTERNAL_TOKEN_REFRESH_MS = 120_000

/** @deprecated prefer EVENTS_POST_CHUNK — kept as the PlanImport call site's name. */
const PLAN_IMPORT_CHUNK = EVENTS_POST_CHUNK

/**
 * AQU-1852: record a mid-apply stop so it is VISIBLE and resumable.
 *
 * The changeset row stays in `committing` — that is the retry-resumable state,
 * and the planned event ids stored at prepare make a re-post idempotent — but
 * it now carries a receipt naming exactly which events landed and why the apply
 * stopped. Before this, a refused batch threw and left a bare `committing` row
 * with no receipt: the approver could not see what had applied, and the next
 * retry started blind.
 */
async function recordPartialApply(
  db: AquillaDb,
  changesetId: string,
  appliedIds: readonly string[],
  priorWarnings: readonly ChangesetWarning[],
  reason: string,
): Promise<void> {
  const receipt: ChangesetReceipt = {
    eventIds: [...appliedIds],
    appliedCount: appliedIds.length,
    staleCount: 0,
    warnings: [
      ...priorWarnings,
      {
        code: 'apply_incomplete',
        fileId: '',
        cellId: '',
        message: `apply stopped partway: ${reason} — retry the commit to resume from here`,
      },
    ],
    committedAt: new Date().toISOString(),
  }
  await db
    .prepare(`UPDATE changesets SET receipt = ?::text::jsonb WHERE id = ? AND status = 'committing'`)
    .bind(JSON.stringify(receipt), changesetId)
    .run()
}

/**
 * AQU-1120: the `file_source_blobs.format` the export route switches on, derived
 * from the caller's declared `fileType`. A format the shared registry doesn't
 * know maps to `custom-original`, which the export route serves as verbatim
 * bytes — an honest round trip is better than claiming a serializer we lack.
 */
function sourceBlobFormat(fileType: string): string {
  const normalized = fileType.trim().toLowerCase().replace(/^\./, '')
  return normalized in SOURCE_ARTIFACT_FORMATS ? normalized : 'custom-original'
}

async function sha256HexUtf8(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/

/** Outcome of one PlanImport apply (AQU-1294). `error` short-circuits before
 *  anything could be applied (no receipt yet); otherwise `receipt` is always
 *  present and `ok` says whether every event landed. The caller owns the
 *  terminal changeset row write — a ProjectSetup plan has more steps to run
 *  after an import succeeds, so the apply must not close the changeset. */
export interface ApplyPlanImportOutcome {
  ok: boolean
  fileId: string
  receipt: ChangesetReceipt | null
  rejected: { id: string; status: number; reason: string }[]
  error: Response | null
}

/**
 * Compile a PlanImport into one file.create + N genesis source.cell.create
 * events (chained by anchorCellId, mirroring the SPA import + bulk /import
 * semantics), route them through the SAME /events perimeter Wave 1 uses (source.*
 * requires PROJECT_LEAD (500) — a contributor credential is 403'd there), keep
 * the file soft-hidden while its chunks are being applied, stamp provenance on
 * applied events, and link the artifact.
 *
 * Writes NO terminal changeset row — see ApplyPlanImportOutcome. `commitPlanImport`
 * wraps it for the sole-command PlanImport changeset; `commit-project-setup.ts`
 * calls it once per import step.
 */
export async function applyPlanImport(
  request: Request,
  env: ExternalEnv,
  db: AquillaDb,
  cred: ApiCredentialContext,
  cs: StoredChangeset,
  cmd: PlanImportCommand,
  opts: {
    /** The prepare-time id ledger for THIS import (a composite plan holds one
     *  per import step, so it cannot be read off cs.plannedIds.planImport). */
    planned?: PlannedEventIds['planImport']
    /** Warnings the receipt starts from (the plan's own summary warnings). */
    baseWarnings?: readonly ChangesetWarning[]
  },
  confirmationId: string | null,
  channel: ProvenanceChannel,
  ctx: Pick<ExecutionContext, 'waitUntil'> | undefined,
  /** AQU-2504: see commitChangesetCore's role gate — true when this project
   *  resolved ONLY on the caller's connector support access, which the
   *  provenance envelope records so the org's members see a platform admin
   *  made the change. */
  viaSupportAccess: boolean,
): Promise<ApplyPlanImportOutcome> {
  const projectId = cs.projectId
  const clientTs = Date.now()

  // W1-B (§4): consume the file id, file.create event id, and per-cell ids
  // minted at prepare. A crash-retry re-posts these IDENTICAL ids, so the
  // /events idempotency layer (INSERT OR IGNORE on event id) dedupes them — no
  // duplicate file, no duplicate source cells. Fall back to minting for
  // changesets staged before the planned-id ledger existed (backward compat).
  const plannedImport = opts.planned
  const fileId = plannedImport?.fileId ?? uuidv7()
  const compiled = compilePlanImport(cmd)

  const fileEvent: RawEvent<'file.create'> = {
    id: plannedImport?.fileEventId ?? uuidv7(),
    schemaVersion: 1,
    kind: 'file.create',
    projectId,
    fileId,
    parentId: null,
    author: cred.username,
    payload: {
      name: cmd.fileName,
      fileType: cmd.fileType,
      kind: cmd.fileType.toLowerCase() === 'tmx' ? 'translation-memory' : cmd.fileType,
      ...(cmd.sourceLanguage !== undefined ? { sourceLanguage: cmd.sourceLanguage } : {}),
      ...(cmd.targetLanguage !== undefined ? { targetLanguage: cmd.targetLanguage } : {}),
      // AQU-1471: stamped ONLY when the command named one. The project-level
      // default is resolved on every read (db/shared/text-direction.ts), so
      // copying it onto the row here would silently turn a project default into
      // 49 per-file overrides and freeze them against a later language change.
      ...(cmd.sourceTextDirection !== undefined ? { sourceTextDirection: cmd.sourceTextDirection } : {}),
      ...(cmd.targetTextDirection !== undefined ? { targetTextDirection: cmd.targetTextDirection } : {}),
      importManifest: compiled.fileSummary,
    },
    clientTs,
  }

  // A staged import is soft-hidden from ordinary file listings until every
  // chunk and artifact binding succeeds. These ids are minted at prepare, so
  // a worker-eviction retry repeats the same state transitions idempotently.
  const hideEvent: RawEvent<'file.delete'> = {
    id: plannedImport?.hideEventId ?? `${fileEvent.id}:import-hide`,
    schemaVersion: 1,
    kind: 'file.delete',
    projectId,
    fileId,
    parentId: null,
    author: cred.username,
    payload: {},
    clientTs,
  }
  const revealEvent: RawEvent<'file.restore'> = {
    id: plannedImport?.revealEventId ?? `${fileEvent.id}:import-reveal`,
    schemaVersion: 1,
    kind: 'file.restore',
    projectId,
    fileId,
    parentId: null,
    author: cred.username,
    payload: {},
    clientTs,
  }

  const useVirtual = cmd.virtual === true
  if (useVirtual && !env.SNAPSHOTS) {
    return {
      ok: false,
      fileId,
      receipt: null,
      rejected: [],
      error: errorResponse('job_failed', 'SNAPSHOTS binding not configured for virtual PlanImport'),
    }
  }

  // Genesis source cells, chained via anchorCellId (null for the first cell).
  // In virtual mode, no source.cell.create events are emitted; source units are
  // written once to an R2 revision manifest via handleRevisionsRequest.
  const cellIds: string[] = compiled.units.map((unit, i) => plannedImport?.cells[i]?.cellId ?? unit.cell.id ?? uuidv7())
  const cellEvents: RawEvent<'source.cell.create'>[] = []
  if (!useVirtual) {
    let prevCellId: string | null = null
    compiled.units.forEach((unit, i) => {
      const cell = unit.cell
      const planned = plannedImport?.cells[i]
      const cellId = cellIds[i]
      cellEvents.push({
        id: planned?.eventId ?? uuidv7(),
        schemaVersion: 1,
        kind: 'source.cell.create',
        projectId,
        fileId,
        cellId,
        parentId: null,
        author: cred.username,
        payload: {
          cellId,
          anchorCellId: prevCellId,
          value: cell.content,
          ...(cell.contentHtml !== undefined ? { valueHtml: cell.contentHtml } : {}),
          ...(unit.canonicalRef !== undefined ? { canonicalRef: unit.canonicalRef } : {}),
          type: unit.type,
          sequenceIndex: unit.sequenceIndex,
          ...(unit.startMs !== undefined ? { startMs: unit.startMs } : {}),
          ...(unit.endMs !== undefined ? { endMs: unit.endMs } : {}),
          metadata: unit.metadata,
        },
        clientTs,
      })
      prevCellId = cellId
    })
  }

  // Explicit target variants reuse the same source unit and name their lane.
  // The source event id is both the first target-chain parent (materialized) and
  // the staleness pin, matching browser bilingual imports. laneId on a current
  // plan is lanes.id; an older staged tag is stamped as targetLang only.
  const laneRows = (await loadProjectSettings(db, projectId)).lanes ?? []
  const buildTargetEvents = (virtualRevEventId?: string): RawEvent<'target.cell.commit'>[] => {
    const out: RawEvent<'target.cell.commit'>[] = []
    compiled.units.forEach((unit, cellIndex) => {
      const cellId = cellIds[cellIndex]
      const sourceEventId = virtualRevEventId ?? cellEvents[cellIndex].id
      const planned = plannedImport?.cells[cellIndex]
      for (const [variantIndex, stored] of (unit.cell.variants ?? []).entries()) {
        const laneStamp = stampStoredLaneId(stored.laneId, laneRows)
        out.push({
          id: planned?.variantEventIds?.[variantIndex] ?? uuidv7(),
          schemaVersion: 1,
          kind: 'target.cell.commit',
          projectId,
          fileId,
          cellId,
          parentId: virtualRevEventId ? null : sourceEventId,
          author: cred.username,
          payload: {
            value: stored.content,
            ...(stored.contentHtml !== undefined ? { valueHtml: stored.contentHtml } : {}),
            sourceEventId,
            ...(virtualRevEventId ? { sourceContentHash: contentHashOf(unit.cell.content) } : {}),
            ...laneStamp,
          },
          clientTs,
        })
      }
    })
    return out
  }
  let targetEvents: RawEvent<'target.cell.commit'>[] = useVirtual ? [] : buildTargetEvents()

  // file.create + file.delete land in the first chunk. file.restore is sent
  // separately only after all content and provenance bindings succeed.
  const stagedEvents: RawEvent[] = useVirtual
    ? [fileEvent, hideEvent]
    : [fileEvent, hideEvent, ...cellEvents, ...targetEvents]
  const allEvents: RawEvent[] = [...stagedEvents, revealEvent]
  const allEventIds = allEvents.map((e) => e.id)

  // AQU-1852: re-minted as the apply runs, for the same reason the
  // SetTranslation path above is — a PLAN_IMPORT_MAX_CELLS import posts ~50
  // chunks, long enough to outlive one 300s token and have the perimeter reject
  // the tail of the file with "token expired".
  let token = ''
  let tokenMintedAt = 0
  const mintIfStale = async (): Promise<Response | null> => {
    if (Date.now() - tokenMintedAt < INTERNAL_TOKEN_REFRESH_MS) return null
    try {
      token = await mintInternalSyncToken(env, db, cred, projectId, fileId)
      tokenMintedAt = Date.now()
      return null
    } catch (err) {
      return toErrorResponse(err)
    }
  }

  const acceptedIds = new Set<string>()
  const rejected: { id: string; status: number; reason: string }[] = []
  for (let i = 0; i < stagedEvents.length; i += PLAN_IMPORT_CHUNK) {
    const mintError = await mintIfStale()
    if (mintError) return { ok: false, fileId, receipt: null, rejected, error: mintError }
    const chunk = stagedEvents.slice(i, i + PLAN_IMPORT_CHUNK)
    const req = new Request('https://internal/events', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: chunk }),
    })
    const res = await handleEventsWriteRequest(req, env, ctx, {
      provenance: buildProvenance(request, cs, confirmationId, channel, viaSupportAccess),
    })
    if (!res) {
      return {
        ok: false, fileId, receipt: null, rejected,
        error: errorResponse('job_failed', 'events perimeter did not respond'),
      }
    }
    const out = (await res.json()) as EventsWriteResponse
    for (const a of out.accepted) acceptedIds.add(a.id)
    for (const r of out.rejected) rejected.push(r)

    // Defence in depth: if file.create projected but file.delete unexpectedly
    // rejected, keep the incomplete file out of normal listings. A successful
    // reveal event below is the sole transition back to deleted_at = NULL.
    if (i === 0 && acceptedIds.has(fileEvent.id)) {
      await db
        .prepare(`UPDATE files SET deleted_at = COALESCE(deleted_at, -1) WHERE id = ? AND project_id = ?`)
        .bind(fileId, projectId)
        .run()
    }
  }

  // AQU-2459 Phase B: write source units as a single pure-virtual R2 revision
  // manifest (zero Postgres `cells` source rows), then emit any bilingual target
  // variants pinned to that revision's event id and source content hashes.
  if (useVirtual && rejected.length === 0 && acceptedIds.has(fileEvent.id)) {
    const mintError = await mintIfStale()
    if (mintError) return { ok: false, fileId, receipt: null, rejected, error: mintError }

    const seenKeys = new Map<string, number>()
    const units: RevisionUnitInput[] = compiled.units.map((unit, i) => {
      const cell = unit.cell
      const cellId = cellIds[i]
      const baseKey = cell.unitKey ?? unit.canonicalRef ?? `cell:${cellId}`
      const n = (seenKeys.get(baseKey) ?? 0) + 1
      seenKeys.set(baseKey, n)
      const unitKey = n === 1 ? baseKey : `${baseKey}#${n}`
      return {
        unitKey,
        positional: !unit.canonicalRef && !cell.unitKey,
        text: cell.content,
        ...(cell.contentHtml !== undefined ? { html: cell.contentHtml } : {}),
        type: unit.type,
        ...(unit.canonicalRef !== undefined ? { canonicalRef: unit.canonicalRef } : {}),
        sequenceIndex: unit.sequenceIndex,
        ...(unit.startMs !== undefined ? { startMs: unit.startMs } : {}),
        ...(unit.endMs !== undefined ? { endMs: unit.endMs } : {}),
        ...(cell.paragraphStart !== undefined ? { paragraphStart: cell.paragraphStart } : {}),
        metadata: unit.metadata,
        cellId,
      }
    })

    let artifactSha256: string | null = null
    if (cmd.artifactId) {
      const artRow = await db
        .prepare(`SELECT sha256 FROM artifacts WHERE id::text = ? AND project_id = ?`)
        .bind(cmd.artifactId, projectId)
        .first<{ sha256: string | null }>()
      if (artRow?.sha256 && SHA256_HEX_RE.test(artRow.sha256)) {
        artifactSha256 = artRow.sha256
      }
    }
    if (!artifactSha256) {
      artifactSha256 = await sha256HexUtf8(JSON.stringify(units))
    }

    const sanitizedType = cmd.fileType.toLowerCase().replace(/[^a-z0-9._-]/g, '_') || 'import'
    const revReq = new Request(
      `https://internal/api/v1/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/revisions`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          artifactSha256,
          stamp: `agent:${sanitizedType}@1`,
          optionsHash: revisionOptionsHash({ fileType: cmd.fileType, fileName: cmd.fileName }),
          origin: 'import',
          virtual: true,
          units,
        }),
      },
    )
    const revRes = await handleRevisionsRequest(revReq, env as RevisionsRouteEnv, ctx)
    if (!revRes || !revRes.ok) {
      const detail = revRes ? await revRes.text().catch(() => '') : 'revisions route did not match'
      return {
        ok: false,
        fileId,
        receipt: null,
        rejected,
        error: errorResponse('job_failed', `virtual source revision failed: ${detail || revRes?.status}`),
      }
    }
    const revBody = (await revRes.json()) as { eventId?: string }
    const revEventId = revBody.eventId ?? ''
    if (revEventId) {
      acceptedIds.add(revEventId)
      allEventIds.push(revEventId)
    }

    targetEvents = buildTargetEvents(revEventId || undefined)
    for (const te of targetEvents) {
      allEvents.push(te)
      allEventIds.push(te.id)
    }
    for (let i = 0; i < targetEvents.length; i += PLAN_IMPORT_CHUNK) {
      const teMintError = await mintIfStale()
      if (teMintError) return { ok: false, fileId, receipt: null, rejected, error: teMintError }
      const chunk = targetEvents.slice(i, i + PLAN_IMPORT_CHUNK)
      const teReq = new Request('https://internal/events', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: chunk }),
      })
      const teRes = await handleEventsWriteRequest(teReq, env, ctx, {
        provenance: buildProvenance(request, cs, confirmationId, channel, viaSupportAccess),
      })
      if (!teRes) {
        return {
          ok: false, fileId, receipt: null, rejected,
          error: errorResponse('job_failed', 'events perimeter did not respond'),
        }
      }
      const out = (await teRes.json()) as EventsWriteResponse
      for (const a of out.accepted) acceptedIds.add(a.id)
      for (const r of out.rejected) rejected.push(r)
    }
  }

  // Nothing applied but events were rejected — surface the reason (a contributor
  // credential is 403'd by the perimeter since source.* needs PROJECT_LEAD 500).
  if (acceptedIds.size === 0 && rejected.length > 0) {
    const anyForbidden = rejected.some((r) => r.status === 403)
    return {
      ok: false, fileId, receipt: null, rejected,
      error: errorResponse(
        anyForbidden ? 'permission_denied' : 'job_failed',
        'no events were applied',
        { rejected: locateRejections(rejected, locateEvents(allEvents)) },
      ),
    }
  }

  // Link the uploaded artifact while the file is still hidden. A binding
  // failure therefore cannot publish a file whose provenance is incomplete.
  const fileApplied = acceptedIds.has(fileEvent.id)
  if (rejected.length === 0 && cmd.artifactId && fileApplied) {
    await db
      .prepare(`UPDATE artifacts SET file_id = ? WHERE id::text = ? AND project_id = ?`)
      .bind(fileId, cmd.artifactId, projectId)
      .run()

    // AQU-1120: browser import writes the `file_source_blobs` side-car (see
    // events/source-artifact-persistence.ts) alongside the artifact rows; the
    // Agent API used to write the artifact + binding only. The export route
    // resolves original bytes through the side-car, so an agent-imported file
    // 404'd on export ("no source blob recorded for this file"). Point the
    // side-car at the artifact's existing R2 object — no byte copy, and the
    // export route already resolves an r2_key-only row for every format.
    const artifactObject = await db
      .prepare(`SELECT r2_key, size_bytes FROM artifacts WHERE id::text = ? AND project_id = ?`)
      .bind(cmd.artifactId, projectId)
      .first<{ r2_key: string | null; size_bytes: number | string | null }>()
    if (artifactObject?.r2_key) {
      await db
        .prepare(
          `INSERT INTO file_source_blobs (file_id, project_id, format, raw_source, r2_key, size_bytes, created_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?)
           ON CONFLICT (file_id) DO UPDATE SET
             project_id = EXCLUDED.project_id,
             format     = EXCLUDED.format,
             raw_source = NULL,
             r2_key     = EXCLUDED.r2_key,
             size_bytes = EXCLUDED.size_bytes,
             created_at = EXCLUDED.created_at`,
        )
        .bind(
          fileId,
          projectId,
          sourceBlobFormat(cmd.fileType),
          artifactObject.r2_key,
          artifactObject.size_bytes === null ? null : Number(artifactObject.size_bytes),
          clientTs,
        )
        .run()
    }

    const conflictColumn = await artifactBindingConflictColumn(db)
    await db
      .prepare(
        `INSERT INTO artifact_bindings (
           id, project_id, artifact_id, file_id, binding_role,
           member_path, profile_id, profile_version, fidelity, manifest, recipe, lane_id
         ) VALUES (?, ?, ?::uuid, ?, 'source', ?, ?, ?, ?, ?::text::jsonb, ?::text::jsonb, ${laneIdResolveSql('source')})
         ON CONFLICT (artifact_id, file_id, binding_role, ${conflictColumn}, member_path)
         DO UPDATE SET
           profile_id = excluded.profile_id,
           profile_version = excluded.profile_version,
           fidelity = excluded.fidelity,
           manifest = excluded.manifest,
           recipe = excluded.recipe,
           updated_at = now()`,
      )
      .bind(
        plannedImport?.artifactBindingId ?? uuidv7(),
        projectId,
        cmd.artifactId,
        fileId,
        cmd.manifest?.memberPath ?? '',
        cmd.manifest?.profileId ?? `agent:${cmd.fileType.toLowerCase()}`,
        cmd.manifest?.profileVersion ?? '1',
        cmd.manifest?.fidelity ?? compiled.fileSummary.fidelity,
        JSON.stringify(compiled.fileSummary),
        cmd.manifest?.recipe ? JSON.stringify(cmd.manifest.recipe) : null,
        // AQU-1240 slice 8: source-side binding -> the project's source lane.
        projectId,
      )
      .run()
  }

  // Reveal only after every staged event and optional binding succeeded.
  if (rejected.length === 0) {
    // AQU-1852: this is the event that un-hides the file, and it is posted
    // after the chunk loop AND the artifact/side-car writes — the point in the
    // apply furthest from the original mint. A stale token here would leave a
    // fully imported file permanently soft-hidden.
    const mintError = await mintIfStale()
    if (mintError) return { ok: false, fileId, receipt: null, rejected, error: mintError }
    const revealRequest = new Request('https://internal/events', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [revealEvent] }),
    })
    const revealResponse = await handleEventsWriteRequest(revealRequest, env, ctx, {
      provenance: buildProvenance(request, cs, confirmationId, channel, viaSupportAccess),
    })
    if (!revealResponse) {
      return {
        ok: false, fileId, receipt: null, rejected,
        error: errorResponse('job_failed', 'events perimeter did not respond'),
      }
    }
    const revealResult = (await revealResponse.json()) as EventsWriteResponse
    for (const accepted of revealResult.accepted) acceptedIds.add(accepted.id)
    for (const rejectedEvent of revealResult.rejected) rejected.push(rejectedEvent)
  }

  // Stamp server-verified provenance on everything that did land, including a
  // partial hidden import. This keeps crash investigation fully auditable.
  const provenance = buildProvenance(request, cs, confirmationId, channel, viaSupportAccess)
  const appliedIds = allEventIds.filter((eventId) => acceptedIds.has(eventId))
  if (appliedIds.length > 0) {
    const placeholders = appliedIds.map(() => '?').join(', ')
    await db
      .prepare(`UPDATE events SET provenance = ?::text::jsonb WHERE id IN (${placeholders})`)
      .bind(JSON.stringify(provenance), ...appliedIds)
      .run()
  }

  const warnings: ChangesetWarning[] = [...(opts.baseWarnings ?? [])]
  warnings.push(...rejectedWarnings(rejected, locateEvents(allEvents)))

  const receipt: ChangesetReceipt = {
    eventIds: appliedIds,
    appliedCount: appliedIds.length,
    staleCount: 0,
    warnings,
    committedAt: new Date().toISOString(),
    fileId,
  }

  return { ok: rejected.length === 0, fileId, receipt, rejected, error: null }
}

/**
 * The sole-command PlanImport changeset: apply the import, then own the
 * terminal changeset row write.
 *
 * Only exposes a terminal committed receipt after every event is accepted. On
 * a partial result the row stays `committing`; a retry re-posts the same
 * prepare-time ids and converges through event idempotency.
 */
async function commitPlanImport(
  request: Request,
  env: ExternalEnv,
  db: AquillaDb,
  cred: ApiCredentialContext,
  cs: StoredChangeset,
  cmd: PlanImportCommand,
  confirmationId: string | null,
  channel: ProvenanceChannel,
  ctx: Pick<ExecutionContext, 'waitUntil'> | undefined,
  /** AQU-2504: see commitChangesetCore's role gate — true when this project
   *  resolved ONLY on the caller's connector support access, which the
   *  provenance envelope records so the org's members see a platform admin
   *  made the change. */
  viaSupportAccess: boolean,
): Promise<Response> {
  const outcome = await applyPlanImport(
    request,
    env,
    db,
    cred,
    cs,
    cmd,
    { ...(cs.plannedIds?.planImport ? { planned: cs.plannedIds.planImport } : {}), baseWarnings: cs.summary.warnings },
    confirmationId,
    channel,
    ctx,
    viaSupportAccess,
  )
  if (outcome.error) return outcome.error
  const receipt = outcome.receipt as ChangesetReceipt

  if (!outcome.ok) {
    await db
      .prepare(`UPDATE changesets SET receipt = ?::text::jsonb WHERE id = ? AND status = 'committing'`)
      .bind(JSON.stringify(receipt), cs.id)
      .run()
    return errorResponse('job_failed', 'import partially failed — retry will resume the same import', {
      receipt,
    })
  }

  await db
    .prepare(
      `UPDATE changesets
          SET status = 'committed', receipt = ?::text::jsonb, confirmation_id = ?, committed_at = now()
        WHERE id = ?`,
    )
    .bind(JSON.stringify(receipt), confirmationId, cs.id)
    .run()

  return Response.json({ receipt })
}

// ── W2-A: receipt-only project-lifecycle commits (spec §2, D8) ────────────────

/** Live org-member role level for (orgId, userId), or null. Mirrors
 *  prepare.ts's resolveOrgRoleLevel — the receipt-only CreateProject commit
 *  re-resolves org membership directly (no project row to hang a project role
 *  off), the live-role re-check pattern the event commits use. */
async function commitOrgRoleLevel(
  db: AquillaDb,
  orgId: number,
  userId: string,
): Promise<number | null> {
  const row = await db
    .prepare(`SELECT role_level FROM org_members WHERE org_id = ? AND user_id = ?`)
    .bind(orgId, userId)
    .first<{ role_level: number }>()
  return row?.role_level ?? null
}

/**
 * Commit a CreateProject (spec §2, receipt-only). Re-checks scope + org role
 * live, runs the shared gates (commit-gates.ts), then applies the row write via
 * createProjectShared, which writes the creator's Owner grant itself
 * (AQU-2357). An id claimed by ANOTHER caller between prepare
 * and commit → `conflict`; the caller's OWN prior attempt (a crash-retry that
 * already inserted) is absorbed idempotently.
 */
async function commitCreateProject(
  db: AquillaDb,
  cred: ApiCredentialContext,
  cs: StoredChangeset,
  cmd: CreateProjectCommand,
  channel: ProvenanceChannel,
): Promise<Response> {
  const wasStaged = cs.status === 'staged'
  const planned = cs.plannedIds?.createProject
  const projectId = planned?.projectId ?? cmd.projectId ?? cs.projectId
  const orgId =
    planned?.orgId ?? (cmd.orgId != null ? Number(cmd.orgId) : null)

  // Live scope + org-role re-check (D8 live-role pattern).
  if (cred.projectId != null) {
    return errorResponse('scope_denied', 'a project-scoped credential cannot create projects')
  }
  const targetOrgStr = orgId == null ? null : String(orgId)
  if (!credentialAllowsOrganization(cred, targetOrgStr)) {
    return errorResponse('scope_denied', 'credential org scope does not match the target org')
  }
  if (orgId != null) {
    const level = await commitOrgRoleLevel(db, orgId, cred.userId)
    if (level == null || level < ROLE.MAINTAINER) {
      return errorResponse('permission_denied', 'org role >= maintainer required to create a project')
    }
  }

  const gate = await receiptOnlyGates(db, cs)
  if (gate instanceof Response) return gate
  const confirmationId = gate.confirmationId

  // Apply. The shared insert writes the creator's Owner grant.
  let inserted: boolean
  try {
    const created = await createProjectShared(db, {
      projectId,
      name: cmd.name,
      orgId,
      createdBy: cred.userId,
      // Lanes become rows. The four project-level language keys are not written.
      ...(cmd.lanes !== undefined ? { lanes: cmd.lanes } : {}),
    })
    inserted = created.inserted
  } catch (err) {
    const message = err instanceof Error ? err.message : 'could not create the project lanes'
    return errorResponse('validation_failed', message)
  }

  if (!inserted) {
    // The id already exists. Distinguish a genuine race (someone else claimed it
    // between prepare and commit → conflict) from this credential owner's own
    // prior crash-retry attempt (idempotent success). A first attempt that finds
    // the row taken is always a race; a retry that finds its own row is not.
    const existing = await db
      .prepare(`SELECT created_by FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<{ created_by: number | string }>()
    const mineByRetry =
      !wasStaged && existing != null && String(existing.created_by) === String(cred.userId)
    if (!mineByRetry) {
      // Non-retryable: move off 'committing' so a later retry can't misread it as
      // its own prior attempt and falsely claim success.
      await db
        .prepare(`UPDATE changesets SET status = 'stale' WHERE id = ? AND status IN ('staged','committing')`)
        .bind(cs.id)
        .run()
      return errorResponse('conflict', `project ${projectId} was created by another caller since prepare`)
    }
  }

  const receipt: ReceiptOnlyReceipt = {
    credentialId: cred.credentialId,
    channel,
    changesetId: cs.id,
    command: 'CreateProject',
    appliedAt: new Date().toISOString(),
    projectId,
  }
  await db
    .prepare(
      `UPDATE changesets
          SET status = 'committed', receipt = ?::text::jsonb, confirmation_id = ?, committed_at = now()
        WHERE id = ?`,
    )
    .bind(JSON.stringify(receipt), confirmationId, cs.id)
    .run()

  return Response.json({ receipt })
}

/**
 * Commit a CreateOrg (AQU-1221, receipt-only). Re-checks the credential scope
 * live, runs the shared gates (commit-gates.ts), then applies the row write via
 * createOrgShared — which writes the `organizations` row and the creator's
 * owner-level (700) `org_members` row in one atomic statement, and touches no
 * billing/entitlement table (a new org is plan=none by absence).
 *
 * Crash-retry: `organizations.id` is a generated identity column, so the plan
 * carries no pinned id to make the insert idempotent. Instead a retry (a
 * changeset already in `committing`) first looks for the org THIS commit
 * created before it died — same creator, same planned name, created within the
 * changeset's own lifetime — and absorbs it rather than minting a second
 * tenant. A first attempt never consults that lookup, so two deliberate
 * same-name creations still produce two orgs.
 */
async function commitCreateOrg(
  db: AquillaDb,
  cred: ApiCredentialContext,
  cs: StoredChangeset,
  cmd: CreateOrgCommand,
  channel: ProvenanceChannel,
): Promise<Response> {
  const wasStaged = cs.status === 'staged'

  // Live scope re-check (D8 live-role pattern): a credential re-scoped between
  // prepare and commit must not slip a tenant through on the stale check.
  if (cred.projectId != null) {
    return errorResponse('scope_denied', 'a project-scoped credential cannot create organizations')
  }
  if (cred.orgId != null || cred.orgIds !== undefined) {
    return errorResponse('scope_denied', 'an org-scoped credential cannot create organizations')
  }

  const gate = await receiptOnlyGates(db, cs)
  if (gate instanceof Response) return gate
  const confirmationId = gate.confirmationId

  let orgId: number
  const priorAttempt = wasStaged
    ? null
    : await findRecentOrgByCreator(db, cred.userId, cmd.name, cs.createdAt)
  if (priorAttempt) {
    orgId = priorAttempt.orgId
  } else {
    const created = await createOrgShared(db, { name: cmd.name, createdBy: cred.userId })
    orgId = created.orgId
  }

  const receipt: ReceiptOnlyReceipt = {
    credentialId: cred.credentialId,
    channel,
    changesetId: cs.id,
    command: 'CreateOrg',
    appliedAt: new Date().toISOString(),
    orgId,
  }
  await writeCommittedReceipt(db, cs.id, receipt, confirmationId)

  return Response.json({ receipt })
}

/**
 * Compile a LinkMedia changeset into cell.audio.attach + cell.audio.select
 * events (Agent API v1.1 §3), routed through the SAME /events perimeter as
 * SetTranslation (cell.audio.* requires CONTRIBUTOR — an observer credential is
 * 403'd there), then stamp provenance and write the receipt.
 *
 * The uploaded audio bytes were stored (at artifact upload) in the audio R2
 * layout keyed by the artifactId; here we copy them under the TARGET cell's
 * file, because the app's native /audio playback route derives the fetch key
 * from the cell's file. The attach/select event ids are the prepare-time ids
 * (§4), so a crash-retry (status='committing') re-posts identical ids the
 * /events idempotency layer dedupes — no double-attach — and re-copies the
 * same bytes to the same key (idempotent).
 */
async function commitLinkMedia(
  request: Request,
  env: ExternalEnv,
  db: AquillaDb,
  cred: ApiCredentialContext,
  cs: StoredChangeset,
  cmds: LinkMediaCommand[],
  confirmationId: string | null,
  channel: ProvenanceChannel,
  ctx: Pick<ExecutionContext, 'waitUntil'> | undefined,
  /** AQU-2504: see commitChangesetCore's role gate — true when this project
   *  resolved ONLY on the caller's connector support access, which the
   *  provenance envelope records so the org's members see a platform admin
   *  made the change. */
  viaSupportAccess: boolean,
): Promise<Response> {
  if (!env.SNAPSHOTS) return errorResponse('job_failed', 'SNAPSHOTS bucket not configured')
  const projectId = cs.projectId
  const clientTs = Date.now()

  // Prepare-time attach/select ids (§4), keyed by (fileId, cellId, artifactId).
  // Fall back to minting for changesets staged before the linkMedia ledger.
  // Unambiguous separator via String.fromCharCode: a NUL character can't
  // appear in a fileId, cellId, or artifactId, unlike a delimiter drawn
  // from their own alphabet.
  const KEY_SEP = String.fromCharCode(0)
  const plannedByKey = new Map(
    (cs.plannedIds?.linkMedia ?? []).map((p) => [
      `${cellKey(p.fileId, p.cellId)}${KEY_SEP}${p.artifactId}`,
      p,
    ]),
  )

  // AQU-2086: the lane each take belongs to. `laneId` on a current plan is
  // lanes.id, resolved at prepare; stampStoredLaneId writes the lane's tag as
  // targetLang alongside it, and stamps nothing for a plan staged before
  // LinkMedia carried a lane (the '' bridge, exactly as before).
  const laneRows = (await loadProjectSettings(db, projectId)).lanes ?? []

  const eventsByFile = new Map<string, RawEvent[]>()
  const allEventIds: string[] = []
  // AQU-1572: which cell each attach event lands on, for the telemetry below;
  // AQU-2086: and what it attached there, for the receipt.
  const attaches: {
    eventId: string
    fileId: string
    cellId: string
    artifactId: string
    audioId: string
    slot: string
    lane: { targetLang?: string; laneId?: string }
    durationMs?: number
  }[] = []

  for (const cmd of cmds) {
    // Re-check the artifact: still present, still audio, same project.
    const artifact = await db
      .prepare(
        `SELECT id, kind, r2_key, audio_id, content_type
           FROM artifacts WHERE id::text = ? AND project_id = ?`,
      )
      .bind(cmd.artifactId, projectId)
      .first<{ id: string; kind: string; r2_key: string; audio_id: string | null; content_type: string | null }>()
    if (!artifact || artifact.kind !== 'audio' || !artifact.audio_id) {
      await db
        .prepare(`UPDATE changesets SET status = 'stale' WHERE id = ? AND status IN ('staged','committing')`)
        .bind(cs.id)
        .run()
      return errorResponse(
        'plan_stale',
        `artifact ${cmd.artifactId} is no longer an audio artifact in this project`,
      )
    }

    // Re-check the target cell still exists (lane-independent — the
    // default-lane entry reports source/any-lane-target existence, so the
    // command's own laneId is deliberately left out of the lookup).
    const cellStates = await resolveCellStates(
      db,
      projectId,
      [{ fileId: cmd.fileId, cellId: cmd.cellId }],
      env.SNAPSHOTS,
    )
    const s = cellStates.get(laneCellKey(cmd.fileId, cmd.cellId))
    if (!s || (!s.sourceExists && !s.targetExists)) {
      await db
        .prepare(`UPDATE changesets SET status = 'stale' WHERE id = ? AND status IN ('staged','committing')`)
        .bind(cs.id)
        .run()
      return errorResponse(
        'plan_stale',
        `cell ${cmd.cellId} in file ${cmd.fileId} no longer exists`,
      )
    }

    // Copy the uploaded bytes under the target cell's file so the app's native
    // /audio route (keyed by the cell's file) serves them. Idempotent on retry.
    const src = await env.SNAPSHOTS.get(artifact.r2_key)
    if (!src) {
      await db
        .prepare(`UPDATE changesets SET status = 'stale' WHERE id = ? AND status IN ('staged','committing')`)
        .bind(cs.id)
        .run()
      return errorResponse('plan_stale', `artifact ${cmd.artifactId} bytes missing from storage`)
    }
    const planned = plannedByKey.get(`${cellKey(cmd.fileId, cmd.cellId)}${KEY_SEP}${cmd.artifactId}`)
    const attachId = planned?.attachEventId ?? uuidv7()
    const selectId = planned?.selectEventId ?? uuidv7()
    // AQU-2086: the take's native id is the prepare-minted, cell-seeded one
    // (db/shared/audio-id.ts) — the SPA tells a dub from the programme clip by
    // that seed, so the artifact's bare UUID never sounded on the Target track.
    // A plan staged before the ledger carried it keeps the artifact's name.
    const audioId = planned?.audioId ?? artifact.audio_id
    const slot = cmd.slot ?? 'recording'
    const lane = stampStoredLaneId(cmd.laneId, laneRows)
    const destKey = audioObjectKey(env, projectId, cmd.fileId, audioId)
    await env.SNAPSHOTS.put(destKey, await src.arrayBuffer(), {
      httpMetadata: artifact.content_type ? { contentType: artifact.content_type } : undefined,
    })
    const url = `frontier-audio://${audioId}`

    const attachEvent: RawEvent<'cell.audio.attach'> = {
      id: attachId,
      schemaVersion: 1,
      kind: 'cell.audio.attach',
      projectId,
      fileId: cmd.fileId,
      cellId: cmd.cellId,
      parentId: null,
      author: cred.username,
      payload: {
        audioId,
        url,
        slot,
        ...(artifact.content_type ? { mimeType: artifact.content_type } : {}),
        ...(cmd.durationMs !== undefined ? { durationMs: cmd.durationMs } : {}),
        // AQU-2086: the lane the take is read in. The projection resolves
        // lane_id from targetLang, and the select below is scoped the same way.
        ...lane,
      },
      clientTs,
    }
    const selectEvent: RawEvent<'cell.audio.select'> = {
      id: selectId,
      schemaVersion: 1,
      kind: 'cell.audio.select',
      projectId,
      fileId: cmd.fileId,
      cellId: cmd.cellId,
      parentId: null,
      author: cred.username,
      payload: { audioId, slot, ...lane },
      clientTs,
    }
    // attach must precede select in the batch so the projection sees the row
    // before the select re-affirms it.
    allEventIds.push(attachId, selectId)
    attaches.push({
      eventId: attachId,
      fileId: cmd.fileId,
      cellId: cmd.cellId,
      artifactId: cmd.artifactId,
      audioId,
      slot,
      lane,
      ...(cmd.durationMs !== undefined ? { durationMs: cmd.durationMs } : {}),
    })
    const list = eventsByFile.get(cmd.fileId)
    if (list) list.push(attachEvent, selectEvent)
    else eventsByFile.set(cmd.fileId, [attachEvent, selectEvent])
  }

  // Route each file's events through the /events perimeter.
  const acceptedIds = new Set<string>()
  const rejected: { id: string; status: number; reason: string }[] = []
  for (const [fileId, events] of eventsByFile) {
    let token: string
    try {
      token = await mintInternalSyncToken(env, db, cred, projectId, fileId)
    } catch (err) {
      return toErrorResponse(err)
    }
    const req = new Request('https://internal/events', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
    })
    const res = await handleEventsWriteRequest(req, env, ctx, {
      provenance: buildProvenance(request, cs, confirmationId, channel, viaSupportAccess),
    })
    if (!res) return errorResponse('job_failed', 'events perimeter did not respond')
    const out = (await res.json()) as EventsWriteResponse
    for (const a of out.accepted) acceptedIds.add(a.id)
    for (const r of out.rejected) rejected.push(r)
  }

  // Nothing applied but events were rejected — surface the reason (an observer
  // credential is 403'd by the perimeter since cell.audio.* needs CONTRIBUTOR).
  const where = locateEvents([...eventsByFile.values()].flat())
  if (acceptedIds.size === 0 && rejected.length > 0) {
    const anyForbidden = rejected.some((r) => r.status === 403)
    return errorResponse(
      anyForbidden ? 'permission_denied' : 'job_failed',
      'no events were applied',
      { rejected: locateRejections(rejected, where) },
    )
  }

  // Stamp the server-verified provenance envelope on applied events.
  const provenance = buildProvenance(request, cs, confirmationId, channel, viaSupportAccess)
  const appliedIds = allEventIds.filter((eid) => acceptedIds.has(eid))
  if (appliedIds.length > 0) {
    const placeholders = appliedIds.map(() => '?').join(', ')
    await db
      .prepare(`UPDATE events SET provenance = ?::text::jsonb WHERE id IN (${placeholders})`)
      .bind(JSON.stringify(provenance), ...appliedIds)
      .run()
  }

  const warnings: ChangesetWarning[] = [...cs.summary.warnings]
  warnings.push(...rejectedWarnings(rejected, where))

  // AQU-2086: what landed, by take. The receipt is how a caller learns the
  // native audio id — the one the app plays, lists and exports — which is not
  // the upload's audioId.
  const landed = attaches.filter((a) => acceptedIds.has(a.eventId))
  const receipt: ChangesetReceipt = {
    eventIds: appliedIds,
    appliedCount: appliedIds.length,
    staleCount: 0,
    warnings,
    committedAt: new Date().toISOString(),
    media: landed.map((a) => ({
      fileId: a.fileId,
      cellId: a.cellId,
      artifactId: a.artifactId,
      audioId: a.audioId,
      slot: a.slot,
      ...(a.lane.laneId ? { laneId: a.lane.laneId } : {}),
    })),
  }

  await db
    .prepare(
      `UPDATE changesets
          SET status = 'committed', receipt = ?::text::jsonb, confirmation_id = ?, committed_at = now()
        WHERE id = ?`,
    )
    .bind(JSON.stringify(receipt), confirmationId, cs.id)
    .run()

  // AQU-1572: one `audio attached` per line whose attach landed. After the
  // terminal write, and before the partial-failure reply: a partly rejected
  // changeset is still committed, and its accepted attaches are real. A
  // session commit reports only with the person's analytics switch on.
  if (reviewTelemetryAllowed(request, channel)) {
    sendReviewTelemetry(
      env,
      ctx,
      cred.username,
      linkMediaTelemetry(
        projectId,
        landed.map((a) => ({
          fileId: a.fileId,
          cellId: a.cellId,
          slot: a.slot,
          lane: a.lane.targetLang ?? '',
          ...(a.durationMs !== undefined ? { durationMs: a.durationMs } : {}),
        })),
        telemetrySourceFor(channel),
      ),
    )
  }

  if (rejected.length > 0) {
    return errorResponse('job_failed', 'link-media partially failed — some events were rejected', {
      receipt,
    })
  }

  return Response.json({ receipt })
}

/**
 * Commit an UpdateProjectSettings (spec §2, receipt-only). Re-checks the project
 * role live (>= MAINTAINER), re-runs the policy-key guard against the LIVE blob
 * (AQU-926 — a policy value changed since prepare must not slip through on a
 * pre-guard approval), runs the shared gates, then applies the version-guarded
 * write via updateProjectSettingsShared — a conflict (the live version drifted
 * from the pinned `ifMatchVersion`) maps to plan_stale. When the validation
 * threshold changed, the shared module's re-projection statements run locally
 * here (sync-worker owns the projection).
 */
async function commitUpdateProjectSettings(
  db: AquillaDb,
  cred: ApiCredentialContext,
  cs: StoredChangeset,
  cmd: UpdateProjectSettingsCommand,
  channel: ProvenanceChannel,
): Promise<Response> {
  const wasStaged = cs.status === 'staged'
  const projectId = cs.projectId

  // H1: re-assert the credential's scope ceiling at commit, matching the event
  // path (which re-checks via mintInternalSyncToken → assertCredentialScope).
  // The receipt-only path mints no internal token, so without this a credential
  // whose scope stopped covering the project between prepare and commit would
  // still apply the write. (The same-credential rule — cred.credentialId ===
  // cs.credentialId — is enforced once for every path at the top of handleCommit.)
  try {
    await assertCredentialScope(db, cred, projectId)
  } catch (err) {
    return toErrorResponse(err)
  }

  const role = await resolveProjectRoleShared(db, { id: cred.userId }, projectId)
  if (!role || role.level < ROLE.MAINTAINER) {
    return errorResponse('permission_denied', 'project role >= maintainer required to update settings')
  }

  // AQU-926 policy guard, re-checked against the LIVE blob BEFORE the gates so
  // a denied commit never consumes the ask-mode confirmation. Only when the
  // live version still matches the pin: a drifted version is already doomed to
  // the apply path's plan_stale (or a crash-retry's own-bump absorption) —
  // labeling that drift permission_denied here would misdiagnose it.
  const expectedVersion = cs.plannedIds?.updateProjectSettings?.version ?? cmd.ifMatchVersion
  const live = await loadProjectSettings(db, projectId)
  if (live.version === expectedVersion) {
    const changedPolicy = changedPolicyKeys(cmd.settings, live.settings)
    if (changedPolicy.length > 0) {
      return errorResponse(
        'permission_denied',
        'policy settings keys are never writable through the agent surface',
        { policyKeys: changedPolicy },
      )
    }
  }

  const gate = await receiptOnlyGates(db, cs)
  if (gate instanceof Response) return gate
  const confirmationId = gate.confirmationId
  const result = await updateProjectSettingsShared(db, {
    projectId,
    settings: cmd.settings,
    ifMatchVersion: expectedVersion,
    updatedBy: cred.userId,
    // The four language keys are rejected at validation. Do not let a leftover
    // key on the stored blob mint a lane row (AQU-1615).
  })

  if (result.status === 'conflict') {
    // A crash-retry whose OWN first attempt already applied the bump lands here:
    // the version-guarded UPDATE now misses because the live version is already
    // expected+1. But a CONCURRENT maintainer writing during the crash window
    // ALSO leaves the live version at expected+1 — treating that as our own apply
    // would silently drop the agent's settings and hand back a false-success
    // receipt. Disambiguate by author, mirroring commitCreateProject's created_by
    // check: absorb it as idempotent success ONLY when the stored updated_by is
    // this credential's user; otherwise it is a genuine concurrent write → stale.
    //
    // Residual ambiguity: if the SAME human wrote these settings via the web UI
    // inside the crash window, updated_by matches and we absorb it as success. We
    // accept that — it is the same human authority, and the version guard bounds
    // the agent's effect to a single bump either way.
    const bumpedByThisUser =
      result.current.version === expectedVersion + 1 &&
      result.current.updatedBy != null &&
      String(result.current.updatedBy) === String(cred.userId)
    if (!wasStaged && bumpedByThisUser) {
      return finishUpdateSettingsReceipt(db, cred, cs, projectId, result.current.version, confirmationId, channel)
    }
    await db
      .prepare(`UPDATE changesets SET status = 'stale' WHERE id = ? AND status IN ('staged','committing')`)
      .bind(cs.id)
      .run()
    return errorResponse('plan_stale', 'settings version changed since prepare', {
      expected: expectedVersion,
      current: result.current.version,
    })
  }
  if (result.status === 'error') {
    return errorResponse('job_failed', result.message)
  }

  return finishUpdateSettingsReceipt(db, cred, cs, projectId, result.settings.version, confirmationId, channel)
}

/** Write the committed receipt for an UpdateProjectSettings commit. */
async function finishUpdateSettingsReceipt(
  db: AquillaDb,
  cred: ApiCredentialContext,
  cs: StoredChangeset,
  projectId: string,
  version: number,
  confirmationId: string | null,
  channel: ProvenanceChannel,
): Promise<Response> {
  const receipt: ReceiptOnlyReceipt = {
    credentialId: cred.credentialId,
    channel,
    changesetId: cs.id,
    command: 'UpdateProjectSettings',
    appliedAt: new Date().toISOString(),
    projectId,
    version,
  }
  await writeCommittedReceipt(db, cs.id, receipt, confirmationId)
  return Response.json({ receipt })
}
