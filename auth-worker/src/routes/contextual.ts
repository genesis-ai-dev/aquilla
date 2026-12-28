// Contextual translation run control (design §8, slice D1). Mounted at
// /api/v2/projects in src/index.ts:
//
//   POST /:projectId/contextual/runs                      start a run (CONTRIBUTOR)
//   GET  /:projectId/contextual/runs?fileId=              snapshot for the pill (VIEWER)
//   POST /:projectId/contextual/runs/:runId/pause|resume|terminate
//   POST /:projectId/contextual/steering                  direction / refresh_span / note
//   POST /:projectId/contextual/react-check               run the react watcher now
//   GET  /:projectId/contextual/drafts?fileId=            staged drafts (VIEWER)
//   GET  /:projectId/contextual/segmentation?fileId=      strategy + preview (VIEWER)
//        optional &strategy=auto|fixed&fixedSize=N        dry-run preview, no write
//   PUT  /:projectId/contextual/segmentation?fileId=      set the strategy (PROJECT_LEAD)
//   POST /:projectId/contextual/segmentation/generate     AI re-segmentation (PROJECT_LEAD)
//   POST /:projectId/contextual/drafts/:draftId/review    {action: applied|rejected}
//
// Execution (no Workflows binding): POST /runs hands the run to its per-run
// Durable Object (src/contextual-run-do.ts, `CONTEXTUAL_RUN_DRIVER`), whose
// alarm drives lib/contextual/tick runOneTick in bounded batches of waves and
// re-arms itself until the run pauses/parks/fails. Where the binding is absent
// — the vitest route suites, an environment deployed before the DO migration —
// `kickLoop` falls back to driving selfTickLoop inside the request's
// executionCtx.waitUntil, which is what this route did before AQU-1845 and
// which the 5-minute cron sweep has always had to rescue.
//
// Either way the driver runs on its OWN makePostgres connection (the
// request-scoped AQUILLA_PG shim closes when the Response returns — same
// gotcha as routes/agent.ts). All run state lives in Postgres, so a dropped
// driver resumes exactly where it stopped; AQU-1845's per-call checkpoint
// (lib/contextual/checkpoint.ts) means it does not re-pay for the model calls
// the dead attempt had already finished.

import { Hono, type Context } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { visibleSourceSql } from "../lib/hidden-cells-scope"
import { ROLE, type Env } from "../types"
import {
  errorJson,
  requireAutopilotReleased,
  requireRole,
  requireWriteRole,
} from "./_contextual-helpers"
import { isAutopilotReleased } from "../lib/contextual/release-gate"
import { runAiGuard } from "../lib/ai-budget"
import { checkAiSpendCeiling } from "../../../db/shared/ai-spend-ceiling"
import { getPlatformSettingsCached } from "../lib/platform-settings"
import { creditGuard } from "../lib/credits"
import { wordCapBody, wordGuard } from "../lib/billing/words"
import { makeCostMeter } from "../lib/cost-meter"
import { listRunTraces, makeTraceRecorder, TRACE_LIST_LIMIT } from "../lib/contextual/traces"
import { AgentUsageMeter, paidCallAdmit, type PaidCallAdmit } from "../lib/billing/agent-usage"
import { admitPaidCall, paidCallMeterMode } from "../lib/billing/paid-call"
import { notifySyncWorkerOfContextualActivity } from "../services/sync-worker-notify"
import { makePostgres, type AquillaDb } from "../../../db/shim/postgres"
import {
  getFileSegmentation,
  setFileSegmentation,
  validateSegmentationInput,
  MAX_BOUNDARIES,
  MAX_NOTE_CHARS,
  MAX_SEGMENT_SIZE,
  MIN_SEGMENT_SIZE,
  type SegmentationInput,
} from "../../../db/shared/file-segmentation"
import { selectCellPairs } from "../lib/agent/tools/select-cells"
import { loadProjectVirtualSourceFiles, type ManifestR2Bucket } from "../../../db/shared/virtual-source-store"
import { segmentWithModel } from "../lib/contextual/segment-model"
import {
  createRun,
  getRun,
  getActiveRun,
  listRuns,
  requestPause,
  confirmPause,
  resumeRun,
  terminateRun,
  parkRun,
  failRun,
  appendSteering,
  readUnconsumedSteering,
  listDrafts,
  listDraftPageByRun,
  countDrafts,
  countDraftsByRun,
  reviewDraft,
  grantSpanAllowance,
  CONTINUE_BATCH_SPANS,
  INPUT_GRANT_CAP,
  INPUT_GRANT_SPANS,
  appendContextualRunEvent,
  listContextualRunEvents,
  CONTEXTUAL_EVENT_LIST_LIMIT,
  CONTEXTUAL_RUN_LIST_DEFAULT_LIMIT,
  CONTEXTUAL_RUN_LIST_MAX_LIMIT,
  transitionRun,
  claimStrandedRuns,
  listAutopilotCandidateFiles,
  listActiveAutopilotRunFiles,
  tryAcquireContextualProjectLease,
  renewContextualProjectLease,
  releaseContextualProjectLease,
  countRecentContextualStarts,
  CONTEXTUAL_MAX_STARTS_PER_USER,
  CONTEXTUAL_START_THROTTLE_WINDOW_SECONDS,
  CONTEXTUAL_PROJECT_LEASE_SECONDS,
  getProjectAutopilotSummary,
  type ContextualRun,
  type ContextualRunStatus,
  type ContextualProjectLease,
  type AppendContextualRunEventInput,
} from "../../../db/shared/contextual-runs"
import { getSceneBrief, listSceneBriefsByRun } from "../../../db/shared/scene-briefs"
import { isRegisteredLaneId, isRegisteredTargetLane, loadProjectContext } from "../lib/contextual/project-context"
import { resolveLane, type LaneRef } from "../../../db/shared/lane-ref"
import { callerMayReadLane } from "../../../db/shared/lane-visibility"
import { computeContextReadiness, computeStartBlockers, type ContextReadiness } from "../lib/contextual/readiness"
import {
  runOneTick,
  makeLlmCall,
  resolveContextualModels,
  resolveOpenRouterUrl,
  resolveSpanSeeds,
  spanLabel,
  runStateFrame,
  persistContextualProgressFrame,
  MAX_WAVE_CONCURRENCY,
  type ContextualProgressFrame,
  type SegmentationPreviewQuery,
} from "../lib/contextual/tick"
import { friendlyScriptureLabel } from "../../../shared/span-label"
import { classifyRunCommandIntent, type RunCommandIntent } from "../../../shared/run-command-intent"
import { decorateActivityLabels, loadCellDisplayIndex } from "../lib/contextual/activity-labels"
import {
  getCachedContextualRead,
  getCachedContextualReadiness,
  invalidateContextualReads,
} from "../lib/contextual/read-cache"
import { decide } from "../lib/jev/decide"
import { makeBibleTickDeps } from "../lib/contextual/bible-deps"
import { reactCheckProject, type StartReactionRun, type WakeReactionRun } from "../lib/react-loop"
import type { LlmCall } from "../lib/contextual/types"
import { checkpointedLlm, discardCheckpoints } from "../lib/contextual/checkpoint"
import { kickRunDriver } from "../lib/contextual/run-driver"

const contextual = new Hono<AuthHonoEnv>()

/** Safety cap on server-side self-continuation. A run longer than this PARKS
 *  where it stands — it must never simply fall out of the loop still marked
 *  'running', because `resumeRun` refuses a running run and nothing could then
 *  restart it. Parked-with-spans-left is a state the sweeper knows how to
 *  wake, so long files finish unattended. */
const MAX_WAVES_PER_LOOP = 50

/** Total spans one project-wide start may drive at once, across every file.
 *  Per-file wave width is divided down to respect it — the ceiling that
 *  matters is the model provider's rate limit, not any one file's size.
 *
 *  A span is NOT one concurrent request: a high-risk span fans its verifier
 *  panel out three-wide (router.ts ALL_VERIFIERS), so peak in-flight requests
 *  are roughly 3x this number. Sized for OpenRouter by default; a self-hosted
 *  upstream with N slots needs CONTEXTUAL_MAX_CONCURRENCY <= N/3, or the
 *  surplus 429s and those retries land in the cost measurement as real work. */
const DEFAULT_MAX_PROJECT_CONCURRENCY = 12
function resolveMaxProjectConcurrency(raw: string | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_MAX_PROJECT_CONCURRENCY
}

/** AQU-1847 — the two ceilings ABOVE the per-project one.
 *
 *  The per-project ceiling alone multiplies: one user with ten self-created
 *  projects had ten times DEFAULT_MAX_PROJECT_CONCURRENCY in flight (~360
 *  requests with the verifier fan-out) and could exhaust the shared provider
 *  key's rate limit for every other tenant.
 *
 *  `org` is the fairness ceiling: two heavy projects in one workspace share it
 *  instead of adding up. `global` is the platform ceiling, and is deliberately
 *  set BELOW what the provider will actually serve — autopilot is background
 *  work and takes a lease, while interactive suggestions and chat take none, so
 *  the gap between this ceiling and the provider's real limit is the headroom
 *  that keeps a user-facing request responsive while autopilot runs hot. */
const DEFAULT_MAX_ORG_CONCURRENCY = 24
const DEFAULT_MAX_GLOBAL_CONCURRENCY = 96
function resolveMaxOrgConcurrency(raw: string | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_MAX_ORG_CONCURRENCY
}
function resolveMaxGlobalConcurrency(raw: string | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_MAX_GLOBAL_CONCURRENCY
}

/** The project's billing workspace, or 0 when it has none. Every unowned
 *  project shares the org-0 bucket on purpose: having no workspace must not be
 *  a way out of the org ceiling. */
async function resolveProjectOrgId(db: AquillaDb, projectId: string): Promise<number> {
  try {
    const row = await db
      .prepare("SELECT org_id FROM projects WHERE id = ?")
      .bind(projectId)
      .first<{ org_id: number | null }>()
    return Number(row?.org_id ?? 0)
  } catch {
    // Capacity must fail SAFE, not open: an unreadable org lands this project
    // in the shared org-0 bucket, which is more restrictive, never less.
    return 0
  }
}
/** Files a single project-wide start will fan out to. Additional eligible
 * files are reported as deferred and become reachable on the next start. */
const MAX_PROJECT_FILES = 24

/** Activity must never become the reason a translation run wedges. Writes are
 * awaited (so they normally precede the live notification) but degrade to a
 * structured warning if a deployment briefly runs ahead of its migration. */
async function appendActivitySafely(
  db: AquillaDb,
  input: AppendContextualRunEventInput,
): Promise<void> {
  try {
    await appendContextualRunEvent(db, input)
  } catch (err) {
    console.warn(`[contextual] activity append failed for run ${input.runId}/${input.kind}:`, err)
  }
}

export async function publishRunStateOutsideTick(
  env: Env,
  db: AquillaDb,
  projectId: string,
  run: ContextualRun,
): Promise<void> {
  const frame = runStateFrame(run)
  try {
    await persistContextualProgressFrame(db, { projectId, fileId: run.fileId }, frame)
  } catch (err) {
    console.warn(`[contextual] activity append failed for run ${run.id}/run_state:`, err)
  }
  try {
    await notifySyncWorkerOfContextualActivity(env, projectId, frame)
  } catch (err) {
    // A control transition is durable before this decorative relay. Never
    // split resume/steering from the driver that will continue the run.
    console.warn(`[contextual] live notification failed for run ${run.id}/run_state:`, err)
  }
}

async function recordRunCreated(db: AquillaDb, run: ContextualRun): Promise<void> {
  await appendActivitySafely(db, {
    runId: run.id,
    projectId: run.projectId,
    fileId: run.fileId,
    kind: "run_created",
    status: "running",
    details: {
      initiatedBy: run.initiatedBy,
      scopeGroup: run.scopeGroup,
      anchorCellId: run.anchorCellId,
      targetLang: run.targetLang,
    },
  })
}

// ── The self-continuing tick loop ───────────────────────────────────────────

/** Exposed for tests: the most recent loop's completion promise, so a test
 *  can await settled background work before asserting (the PGlite harness has
 *  no executionCtx to flush). Production code never reads this. */
export const _test: { lastLoop: Promise<void> | null } = { lastLoop: null }

const PROJECT_LEASE_RETRY_MS = 500
/** A holder that just released capacity waits longer than one waiter poll
 * before trying again. That gives cross-isolate waiters a deterministic turn
 * instead of letting an early file reacquire for all 50 waves. */
const PROJECT_LEASE_REACQUIRE_YIELD_MS = PROJECT_LEASE_RETRY_MS + 250
const PROJECT_LEASE_RENEW_MS = 30_000

function waitForLeaseRetry(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, PROJECT_LEASE_RETRY_MS))
}

function yieldLeaseTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, PROJECT_LEASE_REACQUIRE_YIELD_MS))
}

/** Wait on the durable cross-isolate capacity authority. A pause/terminate
 * must not sit behind model work: return without a lease so runOneTick can
 * observe and settle that control state immediately.
 *
 * AQU-1847: unattended work QUEUES for a slot rather than failing, and says so
 * once. Without that activity line a run waiting behind another project — or
 * another tenant — in the org or platform ceiling was indistinguishable from
 * one that had quietly stalled. The event is written at most once per wave, on
 * the first refusal; acquiring is reported by the ordinary span activity that
 * follows it. */
async function waitForProjectLease(
  db: AquillaDb,
  projectId: string,
  runId: string,
  weight: number,
  limits: { project: number; org: number; global: number },
  orgId: number,
): Promise<ContextualProjectLease | null> {
  let announcedQueued = false
  for (;;) {
    const lease = await tryAcquireContextualProjectLease(db, {
      projectId,
      runId,
      orgId,
      weight,
      limit: limits.project,
      orgLimit: limits.org,
      globalLimit: limits.global,
    })
    if (lease) return lease
    const current = await getRun(db, runId)
    if (!current || current.status !== "running") return null
    if (!announcedQueued) {
      announcedQueued = true
      await appendActivitySafely(db, {
        runId,
        projectId,
        fileId: current.fileId,
        kind: "run_state",
        status: "queued",
        details: {
          done: current.doneSpans,
          total: current.totalSpans,
          failed: current.failedSpans,
        },
      })
    }
    await waitForLeaseRetry()
  }
}

/**
 * Settle only control state when lease acquisition stopped waiting. This path
 * deliberately has no LLM capability: a paused run can be resumed between
 * waitForProjectLease's status read and this read, and that race must retry
 * capacity acquisition rather than execute an unleased wave.
 */
export async function settleRunWithoutProjectLease(
  db: AquillaDb,
  runId: string,
  notify: (frame: ContextualProgressFrame) => Promise<void>,
): Promise<Awaited<ReturnType<typeof runOneTick>>> {
  const current = await getRun(db, runId)
  if (!current) return { continueRun: false, status: "not_found" }
  if (current.status === "running") {
    return { continueRun: true, status: "running" }
  }
  if (current.status === "pausing") {
    const confirmed = await confirmPause(db, runId)
    if (confirmed.status === "ok") {
      try {
        await notify(runStateFrame(confirmed.run))
      } catch (err) {
        console.warn(`[contextual] live notification failed for run ${runId}/run_state:`, err)
      }
      return { continueRun: false, status: "paused" }
    }
  }
  return { continueRun: false, status: current.status }
}

/** Keep a durable lease alive while an upstream request is in flight. The
 * timer covers a single slow provider call; the wrapper checks before/after
 * every call and fails closed if another isolate has already reclaimed the
 * expired capacity. */
function leaseAwareLlm(
  db: AquillaDb,
  lease: ContextualProjectLease,
  base: LlmCall,
): { llm: LlmCall; stop: () => Promise<void> } {
  let lastRenewedAt = Date.now()
  let lost = false
  let renewal: Promise<void> | null = null

  const renew = (): Promise<void> => {
    if (renewal) return renewal
    renewal = (async () => {
      try {
        const ok = await renewContextualProjectLease(db, lease)
        if (ok) lastRenewedAt = Date.now()
        else lost = true
      } catch (err) {
        // Brief DB turbulence is tolerable while the existing lease remains
        // valid. Stop model work before its expiry can make the slot reusable.
        if (Date.now() - lastRenewedAt >= CONTEXTUAL_PROJECT_LEASE_SECONDS * 800) {
          lost = true
        }
        console.warn(`[contextual] project lease renewal failed for run ${lease.runId}:`, err)
      } finally {
        renewal = null
      }
    })()
    return renewal
  }
  const timer = setInterval(() => {
    void renew()
  }, PROJECT_LEASE_RENEW_MS)

  return {
    llm: async (request) => {
      if (Date.now() - lastRenewedAt >= PROJECT_LEASE_RENEW_MS) await renew()
      if (lost) throw new Error("project_concurrency_lease_lost")
      const response = await base(request)
      if (lost) throw new Error("project_concurrency_lease_lost")
      return response
    },
    stop: async () => {
      clearInterval(timer)
      if (renewal) await renewal
    },
  }
}

/** Run waves until the run stops continuing or the safety cap. Owns its own
 *  PG connection (env.AQUILLA_PG dies with the Response); never throws. */
/** Build the usage admission for a run, or undefined when the meter is off.
 *  Fails the run (never runs it unmetered) when the meter is on but the run
 *  has no billing workspace or a non-local rehearsal provider. A run a person
 *  started bills that person; a reaction run has no role snapshot and bills
 *  the project's org as the system user (spec §3.3, AQU-2062). */
async function contextualUsageAdmit(
  env: Env,
  db: AquillaDb,
  projectId: string,
  runId: string,
  notify: (frame: ContextualProgressFrame) => Promise<void>,
): Promise<PaidCallAdmit | undefined> {
  const mode = paidCallMeterMode(env)
  if (mode === "off") return undefined
  if (mode === "unavailable") throw new Error("usage_rehearsal_unavailable")
  const run = await getRun(db, runId)
  const project = await db.prepare("SELECT org_id FROM projects WHERE id = ?").bind(projectId)
    .first<{ org_id: number | null }>()
  const orgId = project?.org_id ?? 0
  if (orgId <= 0) throw new Error("usage_workspace_unavailable")
  const userId = run?.roleSnapshot?.userId ?? null
  const base = paidCallAdmit(new AgentUsageMeter(env, { orgId, userId, projectId }))
  let paused = false
  return async (input) => {
    const admission = await base(input)
    if (!admission.ok && admission.reason === "exhausted" && !paused) {
      paused = true
      // Stop at the span edge, keeping staged drafts reviewable; resume after reset.
      const t = await requestPause(db, runId)
      if (t.status === "ok") await notify(runStateFrame(t.run))
    }
    return admission
  }
}

/** How a driver invocation bounds itself, and what it does when that bound is
 *  reached with spans still queued. The defaults reproduce the waitUntil
 *  driver exactly: 50 waves, then park. The DO driver (contextual-run-do.ts)
 *  passes a much smaller budget and re-arms instead of parking, which is what
 *  lets a run outlive the request that started it (AQU-1845). */
export interface ContextualDriverOptions {
  /** Waves this invocation may drive. Default MAX_WAVES_PER_LOOP. */
  maxWaves?: number
  /**
   * Called instead of parking when the wave budget runs out while the run
   * still has queued spans. Return true to leave the run `running` because
   * another invocation is now scheduled; return false (or omit the hook) to
   * fall back to parking, which is the only safe end state for a run with no
   * driver — `resumeRun` refuses a `running` run, so nothing could restart it.
   */
  onWaveBudgetExhausted?: () => Promise<boolean>
}

export async function selfTickLoop(
  env: Env,
  projectId: string,
  runId: string,
  concurrency?: number,
  options?: ContextualDriverOptions,
): Promise<void> {
  const shim = env.PG_CONNECTION_STRING ? makePostgres(env.PG_CONNECTION_STRING) : null
  const db: AquillaDb = (shim as unknown as AquillaDb) ?? env.AQUILLA_PG
  // The meter writes from this loop, after the request that started it has
  // closed its connection: billing reads and writes go through the loop's own.
  const runEnv: Env = shim ? Object.assign(Object.create(env) as Env, { AQUILLA_PG: db }) : env
  const notify = async (frame: ContextualProgressFrame) =>
    notifySyncWorkerOfContextualActivity(env, projectId, frame)
  // Dev cost meter (AQU pricing exercise): one row per model call, flushed
  // per wave. Buffered so the ledger write never lands inside the model hot
  // path and skews the latency it is recording.
  const meter = makeCostMeter(env, db)
  // Prompt/reply per call for the Team step inspector; flushed with the meter.
  const traces = makeTraceRecorder(env, db, { runId, projectId })
  // AQU-1690: Bible data for the run; its caches last across waves.
  const bible = makeBibleTickDeps(env, db, { projectId, runId }, { traces, meter })
  try {
    const settings = await getPlatformSettingsCached(env)
    // AQU-837 weekly allowance: every graph call reserves before the provider
    // and settles after. The run's persisted role snapshot funds background
    // and sweeper resumes; exhaustion pauses the run at the next span edge.
    const admit = await contextualUsageAdmit(runEnv, db, projectId, runId, notify)
    // AQU-1847: resolved once per loop, not per wave — the project's billing
    // workspace cannot change under a run, and the org ceiling is checked on
    // every acquire anyway.
    const orgId = await resolveProjectOrgId(db, projectId)
    // AQU-2062: the one entitlement check chooses the key every call in this
    // loop uses. It reserves nothing; `admit` reserves each call.
    const entry = await admitPaidCall(runEnv, { orgId, userId: null, projectId, rail: "agent" })
    if (!entry.ok) {
      const paused = await parkRun(db, runId, "awaiting_input")
      if (paused.status === "ok") await publishRunStateOutsideTick(env, db, projectId, paused.run)
      return
    }
    const llm = makeLlmCall({
      url: resolveOpenRouterUrl(env),
      apiKey: entry.apiKey,
      models: resolveContextualModels(env, settings),
      ...(admit ? { admit } : {}),
      ...(Number(env.CONTEXTUAL_MAX_INFLIGHT) > 0
        ? { maxInFlight: Math.floor(Number(env.CONTEXTUAL_MAX_INFLIGHT)) }
        : {}),
      onUsage: (u) =>
        meter.add({
          surface: "autopilot",
          runId,
          projectId,
          kind: "llm",
          label: u.label,
          spanId: u.spanId,
          tier: u.tier,
          model: u.model,
          promptTokens: u.promptTokens,
          completionTokens: u.completionTokens,
          costCents: u.costCents,
          latencyMs: u.latencyMs,
          ok: u.ok,
          ...(u.tokensPerSecond !== undefined ? { tokensPerSecond: u.tokensPerSecond } : {}),
        }),
      onTrace: (t) => traces.add(t),
    })
    const capacityLimits = {
      project: resolveMaxProjectConcurrency(env.CONTEXTUAL_MAX_CONCURRENCY),
      org: resolveMaxOrgConcurrency(env.CONTEXTUAL_MAX_ORG_CONCURRENCY),
      global: resolveMaxGlobalConcurrency(env.CONTEXTUAL_MAX_GLOBAL_CONCURRENCY),
    }
    const maxWaves = Math.max(1, Math.floor(options?.maxWaves ?? MAX_WAVES_PER_LOOP))
    for (let wave = 0; wave < maxWaves; wave++) {
      // Platform daily spend ceiling (AQU-1869), re-checked at every wave
      // edge. Checking only at start would let a run already in flight keep
      // spending for the rest of the day after the floor trips, and one wave
      // is several model calls. Park rather than fail: the work is still
      // queued, and Continue (or the sweeper) resumes it once the ceiling
      // resets at the next UTC day or an operator raises it.
      const spendCeiling = await checkAiSpendCeiling(db, env, "autopilot-tick")
      if (!spendCeiling.ok) {
        const paused = await parkRun(db, runId, "awaiting_input")
        if (paused.status === "ok") {
          await publishRunStateOutsideTick(env, db, projectId, paused.run)
        }
        return
      }
      const weight = Math.max(1, Math.min(
        capacityLimits.project,
        concurrency ?? MAX_WAVE_CONCURRENCY,
      ))
      const tick = async () => {
        const lease = await waitForProjectLease(
          db,
          projectId,
          runId,
          weight,
          capacityLimits,
          orgId,
        )
        if (!lease) {
          return settleRunWithoutProjectLease(db, runId, notify)
        }
        // AQU-1845: one checkpoint per model call, scoped to THIS attempt of
        // THIS wave. A driver killed mid-wave leaves its finished calls behind
        // for the replay to read back instead of re-paying for them.
        const checkpoint = checkpointedLlm(db, { runId, projectId }, llm)
        const guarded = leaseAwareLlm(db, lease, checkpoint.llm)
        try {
          const ticked = await runOneTick({
            db,
            runId,
            llm: guarded.llm,
            notify,
            ...(concurrency ? { concurrency } : {}),
            triage: (input) => decide(runEnv, { purpose: "triage", projectId, ...input }),
            bible,
            r2: runEnv.SNAPSHOTS,
          })
          if (checkpoint.reused > 0) {
            console.log(
              `[contextual] run ${runId} reused ${checkpoint.reused} checkpointed model call(s) on replay`,
            )
          }
          // The wave is over and runOneTick advanced the cursor past it in one
          // guarded write, so nothing here can replay: drop the checkpoints
          // before the next wave writes its own. A throw above deliberately
          // skips this — those rows are precisely what the retry needs. A span
          // that was re-enqueued (blocked) therefore starts cold next time,
          // which is right: "blocked" means its input moved.
          await discardCheckpoints(db, runId)
          return ticked
        } finally {
          await guarded.stop()
          try {
            await releaseContextualProjectLease(db, lease)
          } catch (err) {
            // Capacity fails closed until the short lease expires; completed
            // translation work must not be rewritten as a model failure.
            console.warn(`[contextual] project lease release failed for run ${runId}:`, err)
          }
        }
      }
      const result = await tick()
      await Promise.all([meter.flush(), traces.flush()])
      if (!result.continueRun) return
      // The lease was released in tick()'s finally. Waiters poll at the
      // shorter retry interval, so a different file/isolate gets a chance to
      // acquire before this holder begins its next wave.
      await yieldLeaseTurn()
    }
    // Wave budget spent with spans still queued. A driver that bounds itself
    // per invocation (the DO alarm) re-arms here and keeps the run `running`,
    // because it genuinely still has a driver.
    if (options?.onWaveBudgetExhausted) {
      let rearmed = false
      try {
        rearmed = await options.onWaveBudgetExhausted()
      } catch (err) {
        // A failed re-arm must not leave the run 'running' with no driver.
        console.warn(`[contextual] driver re-arm failed for run ${runId}:`, err)
      }
      if (rearmed) return
    }
    // Cap reached with spans still queued. Park (never leave it 'running' with
    // no driver) so resume, steering, or the sweeper can pick it back up.
    //
    // `awaiting_input` rather than `work_exhausted` (AQU-1300): work IS still
    // queued, and calling that "finished" is the exact lie the park reason
    // exists to prevent. It also surfaces Continue, which is precisely the
    // action that gives this run a driver again.
    const parked = await parkRun(db, runId, "awaiting_input")
    if (parked.status === "ok") {
      await publishRunStateOutsideTick(env, db, projectId, parked.run)
    }
  } catch (err) {
    // Last-resort settlement — the run must never wedge in 'running'.
    const message = err instanceof Error ? err.message : String(err)
    try {
      const failed = await failRun(db, runId, message)
      if (failed.status === "ok") {
        await publishRunStateOutsideTick(env, db, projectId, failed.run)
      }
    } catch {
      /* connection gone — the guarded transitions keep the row consistent */
    }
    console.error(`[contextual] tick loop failed for run ${runId}:`, err)
  } finally {
    // Drain before the connection closes — a return/throw above skips the
    // per-wave flush, and those rows are the tail of the run.
    await meter.flush()
    // Checkpoints only exist to serve a replay of the wave in flight. Once
    // this driver is leaving, the only replay that could use them is one this
    // invocation already served, so drop them rather than leave the retention
    // sweep to it. A crash that skips this `finally` entirely is the case the
    // sweep covers.
    await discardCheckpoints(db, runId)
    if (shim) {
      try {
        await shim.close()
      } catch {
        /* already closed */
      }
    }
  }
}

/**
 * Hand a run to its Durable Object driver (AQU-1845), falling back to the
 * in-request `waitUntil` loop when `CONTEXTUAL_RUN_DRIVER` is not bound.
 *
 * The DO is the real driver: it owns its own invocation budget and re-arms
 * itself, so the run finishes whether or not the browser tab that started it
 * is still open. The fallback keeps the route working wherever the binding is
 * absent — the vitest route suites and any environment deployed before the
 * migration lands — with exactly the behaviour it had before: waves until the
 * request's `waitUntil` runs out, then the cron re-adopts.
 *
 * Either way the work this schedules is exposed on `_test.lastLoop` for tests
 * to await; production code never reads it.
 */
export function kickLoop(
  c: Context<AuthHonoEnv>,
  projectId: string,
  runId: string,
  concurrency?: number,
): void {
  const projectConcurrency = resolveMaxProjectConcurrency(c.env.CONTEXTUAL_MAX_CONCURRENCY)
  // Preserve runOneTick's adaptive wave sizing unless the configured project
  // ceiling is narrower than its normal six-span maximum.
  const boundedConcurrency = concurrency
    ?? (projectConcurrency < MAX_WAVE_CONCURRENCY ? projectConcurrency : undefined)
  const kicked = kickRunDriver(c.env, projectId, runId, boundedConcurrency)
  if (kicked) {
    _test.lastLoop = kicked
    background(c, kicked)
    return
  }
  const loop = selfTickLoop(c.env, projectId, runId, boundedConcurrency)
  _test.lastLoop = loop
  background(c, loop)
}

/** `c.executionCtx` throws when there is none (vitest) — fall back to a
 *  floating promise, which `_test.lastLoop` has already captured. */
function background(c: Context<AuthHonoEnv>, work: Promise<void>): void {
  try {
    c.executionCtx.waitUntil(work)
  } catch {
    void work.catch(() => {})
  }
}

/** Start one driver per selected file. Each wave independently acquires the
 * durable weighted project lease; the aggregate promise also makes the real
 * route test wait for every producer, not whichever loop was kicked last.
 *
 * With `CONTEXTUAL_RUN_DRIVER` bound these are N independent Durable Objects,
 * so a 24-file project no longer depends on one request's `waitUntil` budget
 * to reach its last file (AQU-1845). */
function kickProjectLoops(
  c: Context<AuthHonoEnv>,
  projectId: string,
  runIds: string[],
  perFileConcurrency: number,
): void {
  if (runIds.length === 0) return
  const loops = runIds.map((runId) =>
    kickRunDriver(c.env, projectId, runId, perFileConcurrency)
      ?? selfTickLoop(c.env, projectId, runId, perFileConcurrency),
  )
  const settled = Promise.allSettled(loops).then(() => {})
  _test.lastLoop = settled
  background(c, settled)
}

/**
 * Restart runs whose driver died, and wake runs that parked with spans left.
 *
 * Called from the auth-worker cron (every 5 minutes). Without it, a run whose
 * driver died stays 'running' with nothing driving it — unresumable, because
 * `resumeRun` only accepts paused|parked — and the pill spins until a human
 * terminates it. Best-effort by contract: a sweep that throws must never fail
 * the cron's other work.
 *
 * Since AQU-1845 this is the safety net it was always described as rather than
 * the main driver: a healthy run is driven by its own Durable Object between
 * waves, so it never waits five minutes for this sweep, and the `limit` here
 * is no longer a platform-wide throughput ceiling. The sweep hands each
 * adopted run to its DO where the binding exists, which is also why its
 * `done` handle now usually settles as soon as the handshakes do.
 */
export interface SweepResult {
  /** Runs this sweep adopted. */
  adopted: number
  /**
   * Settles when every adopted run has a driver that no longer needs this
   * caller's connection.
   *
   * The caller MUST keep its Postgres connection alive until this resolves.
   * Where the run went to its Durable Object (AQU-1845) that is just the
   * handshake, and the object opens its own connection. Where it fell back to
   * the in-request loop, `selfTickLoop` only opens its own connection when
   * `PG_CONNECTION_STRING` is configured; otherwise it borrows
   * `env.AQUILLA_PG`, and the cron closes that in its `finally`. Without this
   * handle the sweep would adopt runs and then yank the connection out from
   * under them — worse than not sweeping, because the adoption already
   * refreshed their heartbeats.
   */
  done: Promise<void>
}

export async function sweepStrandedContextualRuns(env: Env, limit = 10): Promise<SweepResult> {
  const db = env.AQUILLA_PG
  if (!db) return { adopted: 0, done: Promise.resolve() }
  let adopted: Awaited<ReturnType<typeof claimStrandedRuns>> = []
  try {
    adopted = await claimStrandedRuns(db, limit)
  } catch (err) {
    console.warn("[contextual] stranded-run sweep query failed:", err)
    return { adopted: 0, done: Promise.resolve() }
  }
  const byProject = new Map<string, typeof adopted>()
  for (const run of adopted) {
    const projectRuns = byProject.get(run.projectId) ?? []
    projectRuns.push(run)
    byProject.set(run.projectId, projectRuns)
  }
  // AQU-1050 — subsequent AI work. A project whose lead has switched Autopilot
  // off must not have its stranded runs driven onward by the cron; that is the
  // "disabling stops new work" half of the flag, and the sweep is the one
  // caller with no human behind it. The run rows are left exactly as they are
  // — status, cursor, drafts and activity all intact — so switching the flag
  // back on resumes them on a later sweep instead of losing their place.
  // Their heartbeats were refreshed by the claim above, so they will be
  // re-offered each sweep and quietly declined again; that costs one UPDATE
  // every five minutes and keeps the re-enable path free, which is the better
  // trade than parking a run the operator never asked us to touch.
  let declined = 0
  for (const [projectId, runs] of [...byProject.entries()]) {
    let released = false
    try {
      released = await isAutopilotReleased(db, projectId)
    } catch (err) {
      // Unreadable settings are not consent. Fail closed and try next sweep.
      console.warn(`[contextual] release-flag read failed for ${projectId}:`, err)
    }
    if (released) continue
    byProject.delete(projectId)
    declined += runs.length
  }
  if (declined > 0) {
    console.log(`[contextual cron] left ${declined} run(s) alone — Autopilot is off for their project`)
  }
  const projectConcurrency = resolveMaxProjectConcurrency(env.CONTEXTUAL_MAX_CONCURRENCY)
  const projectLoops = [...byProject.entries()].map(([projectId, runs]) => {
    const perFile = Math.min(
      MAX_WAVE_CONCURRENCY,
      Math.max(1, Math.floor(projectConcurrency / runs.length)),
    )
    return Promise.allSettled(
      runs.map((run) =>
        kickRunDriver(env, projectId, run.id, perFile)
          ?? selfTickLoop(env, projectId, run.id, perFile),
      ),
    ).then(() => {})
  })
  const done = Promise.allSettled(projectLoops).then(() => {})
  if (projectLoops.length > 0) _test.lastLoop = done
  return {
    // Runs actually DRIVEN, not runs claimed: the cron logs this number as
    // "resumed N stranded run(s)", and a declined run was not resumed.
    adopted: adopted.length - declined,
    done,
  }
}

// ── Reactions (v3 react loop) ───────────────────────────────────────────────

/** `contextual_runs.initiated_by` for a run the react watcher started. Not a
 *  username: the SPA badges these conversations as "reacted to your changes"
 *  off exactly this value. */
export const REACTION_INITIATOR = "reaction"

/**
 * Start one reaction run. Lives here, beside `selfTickLoop`, so a reaction
 * goes through the SAME path a human start does — `createRun`'s refuse-second-
 * active-run, the durable project concurrency lease, the tick loop, the
 * activity record and the live frame. lib/react-loop.ts takes this as an
 * injected dependency (`StartReactionRun`) rather than importing it, which is
 * what keeps the two modules from importing each other.
 *
 * Guards versus the human start route: the org credit and word caps are
 * enforced identically (they are org-scoped, so autonomous spend is capped the
 * same way attended spend is). `runAiGuard` is NOT — it is a per-USER AI
 * budget, and a reaction has no user to charge it to. The lane is always the
 * default (''), matching the project-wide autopilot fan-out; reacting on a
 * named multilingual lane is a follow-up.
 */
export const startReactionRun: StartReactionRun = async (env, input) => {
  if (!env.OPENROUTER_API_KEY) return { status: "skipped", reason: "not_configured" }

  let orgId = 0
  try {
    const projectRow = await env.AQUILLA_PG
      .prepare("SELECT org_id FROM projects WHERE id = ?")
      .bind(input.projectId)
      .first<{ org_id: number | null }>()
    orgId = projectRow?.org_id ?? 0
  } catch {
    /* best-effort — degrade to org 0, exactly as the start route does */
  }
  // Legacy credit/word caps only while the meter is off; the meter's own
  // allowance pauses a metered run at its next call (contextualUsageAdmit).
  if (paidCallMeterMode(env) === "off") {
    const credit = await creditGuard(env.AQUILLA_PG, env, orgId, "agent")
    if (!credit.ok) return { status: "skipped", reason: `credit_cap_exceeded (${credit.reason})` }
    const words = await wordGuard(env.AQUILLA_PG, orgId)
    if (!words.ok) return { status: "skipped", reason: `word_cap_exceeded (${words.reason})` }
  }
  // AQU-2062: the one entitlement check (plan, key, platform spend ceiling,
  // AQU-1869). An autonomous reaction has no user to tell, so it simply
  // declines and says why. It runs as the system user (spec §3.3).
  const entry = await admitPaidCall(env, { orgId, userId: null, projectId: input.projectId, rail: "agent" })
  if (!entry.ok) return { status: "skipped", reason: entry.body.error }

  const created = await createRun(env.AQUILLA_PG, {
    projectId: input.projectId,
    fileId: input.fileId,
    // AQU-1610: the lane id when the edit resolved to one, the tag otherwise.
    ...(input.laneId ? { laneId: input.laneId } : { targetLang: input.targetLang }),
    initiatedBy: REACTION_INITIATOR,
    ...(input.anchorCellId ? { anchorCellId: input.anchorCellId } : {}),
  })
  if (created.status === "active_exists") {
    return { status: "skipped", reason: "a run is already active on this file" }
  }

  // Queue the auto-steering BEFORE the driver starts: runOneTick consumes
  // steering ahead of picking a wave, so the direction shapes the very first
  // span rather than arriving after the reaction has already drafted.
  const steer = await appendSteering(env.AQUILLA_PG, {
    projectId: input.projectId,
    fileId: input.fileId,
    runId: created.run.id,
    kind: "direction",
    body: input.direction,
    createdBy: REACTION_INITIATOR,
  })
  if (steer.status === "validation_failed") {
    console.warn(`[react] auto-steering rejected for run ${created.run.id}: ${steer.message}`)
  }

  await recordRunCreated(env.AQUILLA_PG, created.run)
  try {
    await notifySyncWorkerOfContextualActivity(env, input.projectId, runStateFrame(created.run))
  } catch (err) {
    console.warn(`[react] start notify failed for run ${created.run.id}:`, err)
  }
  return {
    status: "ok",
    runId: created.run.id,
    done: kickRunDriver(env, input.projectId, created.run.id)
      ?? selfTickLoop(env, input.projectId, created.run.id),
  }
}

/** Wake a PARKED run with reaction steering instead of starting a rival run.
 *  Mirrors the human steering route's wake path (queue direction → resume →
 *  drive) under the same budget guards as a fresh reaction start. */
export const wakeReactionRun: WakeReactionRun = async (env, input) => {
  if (!env.OPENROUTER_API_KEY) return { status: "skipped", reason: "not_configured" }

  let orgId = 0
  try {
    const projectRow = await env.AQUILLA_PG
      .prepare("SELECT org_id FROM projects WHERE id = ?")
      .bind(input.projectId)
      .first<{ org_id: number | null }>()
    orgId = projectRow?.org_id ?? 0
  } catch {
    /* best-effort — degrade to org 0, exactly as the start route does */
  }
  // Legacy credit/word caps only while the meter is off; the meter's own
  // allowance pauses a metered run at its next call (contextualUsageAdmit).
  if (paidCallMeterMode(env) === "off") {
    const credit = await creditGuard(env.AQUILLA_PG, env, orgId, "agent")
    if (!credit.ok) return { status: "skipped", reason: `credit_cap_exceeded (${credit.reason})` }
    const words = await wordGuard(env.AQUILLA_PG, orgId)
    if (!words.ok) return { status: "skipped", reason: `word_cap_exceeded (${words.reason})` }
  }
  // AQU-2062: the one entitlement check (plan, key, platform spend ceiling,
  // AQU-1869). An autonomous reaction has no user to tell, so it simply
  // declines and says why. It runs as the system user (spec §3.3).
  const entry = await admitPaidCall(env, { orgId, userId: null, projectId: input.projectId, rail: "agent" })
  if (!entry.ok) return { status: "skipped", reason: entry.body.error }

  // An EXHAUSTED parked run (every span settled) has nothing left to drive —
  // waking it would consume the steering and re-park untouched. Retire it and
  // start a fresh reaction run over the file's CURRENT state instead; the old
  // conversation stays in the list as finished history.
  // Dev's park reason is the authority (AQU-1300): `work_exhausted` means the
  // work-list is spent, so waking would re-park untouched.
  if (input.parkReason === "work_exhausted") {
    const retired = await terminateRun(env.AQUILLA_PG, input.runId)
    if (retired.status !== "ok") {
      return { status: "skipped", reason: `wake_failed (retire ${retired.status})` }
    }
    try {
      await publishRunStateOutsideTick(env, env.AQUILLA_PG, input.projectId, retired.run)
    } catch (err) {
      console.warn(`[react] retire notify failed for run ${input.runId}:`, err)
    }
    return startReactionRun(env, {
      projectId: input.projectId,
      fileId: input.fileId,
      laneId: input.laneId,
      targetLang: input.targetLang,
      anchorCellId: input.anchorCellId,
      direction: input.direction,
    })
  }

  // Queue the steering BEFORE resuming, so the woken tick's steering read
  // picks the direction up ahead of its first wave.
  const steer = await appendSteering(env.AQUILLA_PG, {
    projectId: input.projectId,
    fileId: input.fileId,
    runId: input.runId,
    kind: "direction",
    body: input.direction,
    createdBy: REACTION_INITIATOR,
  })
  if (steer.status === "validation_failed") {
    return { status: "skipped", reason: "wake_failed (steering rejected)" }
  }
  await appendActivitySafely(env.AQUILLA_PG, {
    runId: input.runId,
    projectId: input.projectId,
    fileId: input.fileId,
    kind: "steering_queued",
    status: "queued",
    details: { steeringId: steer.entry.id, steeringKind: steer.entry.kind },
  })

  // An expert edit is the human input the trust gate waits for — the same
  // grant a draft review buys (AQU-1300), capped so a stream of edits cannot
  // silently fund an unattended run. Granting BEFORE resuming is what keeps
  // the woken run from bouncing straight back to parked.
  await grantSpanAllowance(env.AQUILLA_PG, input.runId, {
    spans: INPUT_GRANT_SPANS,
    cap: INPUT_GRANT_CAP,
  })
  const resumed = await resumeRun(env.AQUILLA_PG, input.runId)
  if (resumed.status !== "ok") {
    return { status: "skipped", reason: `wake_failed (${resumed.status})` }
  }
  try {
    await publishRunStateOutsideTick(env, env.AQUILLA_PG, input.projectId, resumed.run)
  } catch (err) {
    console.warn(`[react] wake notify failed for run ${input.runId}:`, err)
  }
  return {
    status: "ok",
    runId: input.runId,
    done: kickRunDriver(env, input.projectId, input.runId)
      ?? selfTickLoop(env, input.projectId, input.runId),
  }
}

// ── Routes ──────────────────────────────────────────────────────────────────

const startSchema = z.object({
  // Optional only for a project-wide start, which derives its own file list.
  fileId: z.string().min(1).optional(),
  /** AQU-1610: the lane's id — the identity a run is keyed on. */
  laneId: z.string().max(64).optional(),
  /** Legacy tag. Still accepted: the SPA deploys separately from the Worker
   *  and switches to ids in AQU-1613. */
  targetLang: z.string().max(64).optional(),
  /** Cell the user was looking at — the first wave starts there. */
  anchorCellId: z.string().max(256).optional(),
  /** "file" (default) drafts one file; "project" fans out across every
   *  discourse file with work left. */
  scope: z.enum(["file", "project"]).optional(),
  /** AQU-1300: the explicit "translate the whole file/project" choice, which
   *  starts the run with no span budget. Absent/false is the trust-gated
   *  default — draft one passage, then park and ask. A project-scope start
   *  applies it PER FILE, so "everything" still means every file's own scope
   *  rather than one file eating the fan-out. */
  translateEverything: z.boolean().optional(),
})

// POST /:projectId/contextual/runs — start a run (CONTRIBUTOR: this is
// translation work product). Guards mirror routes/agent.ts: AI-budget guard on
// the mid model + org credit guard BEFORE any work starts.
contextual.post(
  "/:projectId/contextual/runs",
  authMiddleware,
  zValidator("json", startSchema),
  async (c) => {
    const projectId = c.req.param("projectId") ?? ""
    const gate = await requireWriteRole(c, projectId, ROLE.CONTRIBUTOR, "start an Autopilot run")
    if (!gate.ok) return gate.res
    // AQU-1050 — admission. The release flag is checked before every other
    // guard below: a project that never opted in should not be told which of
    // its languages or briefs are missing, and must never reach the budget
    // guards, which is where the spend starts.
    const released = await requireAutopilotReleased(c, projectId)
    if (!released.ok) return released.res
    if (!c.env.OPENROUTER_API_KEY) {
      const { body, status } = errorJson("not_configured", "OPENROUTER_API_KEY is not configured", 500)
      return c.json(body, status)
    }

    const user = c.get("user")

    // AQU-1847 — per-user start throttle, checked before the lane, context and
    // budget lookups below: the point of a throttle is to refuse without doing
    // the work. It bounds what the capacity ceilings cannot. A start is cheap
    // in slots but creates up to MAX_PROJECT_FILES runs, and a loop of starts
    // leaves the lease table full of queued waves no human is waiting on.
    const recentStarts = await countRecentContextualStarts(c.env.AQUILLA_PG, user.id)
    if (recentStarts >= CONTEXTUAL_MAX_STARTS_PER_USER) {
      const { body: err, status } = errorJson(
        "start_throttled",
        `Too many Autopilot runs started. You can start ${CONTEXTUAL_MAX_STARTS_PER_USER} runs every `
          + `${Math.round(CONTEXTUAL_START_THROTTLE_WINDOW_SECONDS / 60)} minutes — wait a moment and try again.`,
        429,
        { retryAfterSeconds: CONTEXTUAL_START_THROTTLE_WINDOW_SECONDS },
      )
      return c.json(err, status)
    }

    const body = c.req.valid("json")
    // AQU-1610: a lane id names exactly one lane and is checked against its
    // own row; a tag is still accepted and checked the old way.
    const laneIdParam = (body.laneId ?? "").trim()
    const laneTag = (body.targetLang ?? "").trim()
    const lane: LaneRef = laneIdParam ? { laneId: laneIdParam } : { targetLang: laneTag }
    const registered = laneIdParam
      ? await isRegisteredLaneId(c.env.AQUILLA_PG, projectId, laneIdParam)
      : await isRegisteredTargetLane(c.env.AQUILLA_PG, projectId, laneTag)
    if (!registered) {
      const { body: err, status } = errorJson(
        "validation_failed",
        "That target-language lane is not registered on this project.",
        400,
      )
      return c.json(err, status)
    }
    const laneDenied = await laneAccessResponse(c, projectId, gate.level, lane)
    if (laneDenied) return laneDenied

    // Minimum steering context (AQU-827). Checked before the budget/credit
    // guards because it is a precondition, not a spend decision: a project
    // missing its languages or any instructions cannot be steered, and the run would
    // bill for fluent output nobody asked for. Covers BOTH scopes — the
    // file-scoped pill and the project-wide start land on this route.
    const startBlockers = computeStartBlockers(
      await loadProjectContext(c.env.AQUILLA_PG, projectId),
    )
    if (startBlockers.length > 0) {
      const { body: err, status } = errorJson(
        "context_required",
        "Autopilot needs the project's source and target languages and project translation instructions before it can start.",
        400,
        { missing: startBlockers },
      )
      return c.json(err, status)
    }

    const settings = await getPlatformSettingsCached(c.env)
    const models = resolveContextualModels(c.env, settings)
    const guard = await runAiGuard(models.mid, user.id, c.env.AQUILLA_PG, c.env)
    if (!guard.ok) return c.json(guard.body, guard.status)

    let orgId = 0
    try {
      const projectRow = await c.env.AQUILLA_PG
        .prepare("SELECT org_id FROM projects WHERE id = ?")
        .bind(projectId)
        .first<{ org_id: number | null }>()
      orgId = projectRow?.org_id ?? 0
    } catch {
      /* best-effort — degrade to org 0 */
    }
    // AQU-2062: the one entitlement check (plan, key, platform spend ceiling
    // — AQU-1869). Autopilot is the heaviest paid surface per start, so it is
    // refused before a run row exists. The meter never funds an unowned
    // project from org 0, and retires the legacy guards for runs it meters.
    const preflight = await admitPaidCall(c.env, { orgId, userId: user.id, projectId, rail: "agent", requestUrl: c.req.url })
    if (!preflight.ok) return c.json(preflight.body, preflight.status)
    if (paidCallMeterMode(c.env, c.req.url) === "off") {
      const credit = await creditGuard(c.env.AQUILLA_PG, c.env, orgId, "agent")
      if (!credit.ok) {
        const { body: err, status } = errorJson(
          "credit_cap_exceeded",
          "Agent credit cap reached. Contact your org admin.",
          429,
          { reason: credit.reason },
        )
        return c.json(err, status)
      }
      const words = await wordGuard(c.env.AQUILLA_PG, orgId)
      if (!words.ok) return c.json(wordCapBody(words.reason), 429)
    }

    const roleSnapshot = { userId: user.id, username: user.username, level: gate.level }
    // ── Project-wide start: one graph per file, all of them at once ──
    if (body.scope === "project") {
      // AQU-935: discovery and conflict detection both read the lane the start
      // request named. Without it a multi-lane project's second language sees
      // the default lane's finished work and its in-flight runs, so a start
      // there either finds nothing to do or skips every file as "already
      // running". `lane` is `''` for a single-language project — unchanged.
      const [candidates, activeFiles] = await Promise.all([
        listAutopilotCandidateFiles(c.env.AQUILLA_PG, projectId, lane),
        listActiveAutopilotRunFiles(c.env.AQUILLA_PG, projectId, lane),
      ])
      if (candidates.length === 0) {
        const { body: err, status } = errorJson(
          "validation_failed",
          "no files in this project have untranslated text to draft",
          400,
        )
        return c.json(err, status)
      }
      const activeDetailsByFile = new Map(activeFiles.map((active) => [active.fileId, active]))
      const skipped: { fileId: string; reason: string }[] = []
      const eligible = candidates.filter((file) => {
        const active = activeDetailsByFile.get(file.fileId)
        if (!active) return true
        const reason = active.status === "parked"
          ? active.workQueued
            ? "work queued"
            : "idle run owns file; review or stop it before rerunning"
          : active.status === "paused"
            ? "paused"
            : active.status === "pausing"
              ? "pause pending"
              : "already running"
        skipped.push({ fileId: file.fileId, reason })
        return false
      })
      const selected = eligible.slice(0, MAX_PROJECT_FILES)
      const deferredCount = eligible.length - selected.length
      const projectConcurrency = resolveMaxProjectConcurrency(c.env.CONTEXTUAL_MAX_CONCURRENCY)
      // Divide the global ceiling across files so a 24-file fan-out doesn't
      // multiply into 144 concurrent model calls. When there are more files
      // than slots, the durable project lease queues their waves at this ceiling.
      const perFile = selected.length > 0
        ? Math.min(
            MAX_WAVE_CONCURRENCY,
            Math.max(1, Math.floor(projectConcurrency / selected.length)),
          )
        : 1
      const scopeGroup = crypto.randomUUID()
      const started: { runId: string; fileId: string }[] = []
      try {
        for (const file of selected) {
          let made: Awaited<ReturnType<typeof createRun>>
          try {
            made = await createRun(c.env.AQUILLA_PG, {
              projectId,
              fileId: file.fileId,
              ...lane,
              initiatedBy: user.username,
              roleSnapshot,
              scopeGroup,
              ...(body.anchorCellId ? { anchorCellId: body.anchorCellId } : {}),
              ...(body.translateEverything ? { spanAllowance: null } : {}),
            })
          } catch (err) {
            // A single corrupt/racing candidate must not strand earlier rows
            // or make later eligible files unreachable in this batch.
            console.error(`[contextual] project start failed for ${projectId}/${file.fileId}:`, err)
            skipped.push({ fileId: file.fileId, reason: "start_failed" })
            continue
          }
          if (made.status === "active_exists") {
            // Already running is not a failure — it is the same work in flight.
            skipped.push({ fileId: file.fileId, reason: "already running" })
            continue
          }
          await recordRunCreated(c.env.AQUILLA_PG, made.run)
          // Record ownership before the non-durable relay: even if notify is
          // briefly unavailable, finally below still gives this run a driver.
          started.push({ runId: made.run.id, fileId: file.fileId })
          try {
            await notifySyncWorkerOfContextualActivity(c.env, projectId, runStateFrame(made.run))
          } catch (err) {
            console.warn(`[contextual] project start notify failed for run ${made.run.id}:`, err)
          }
        }
      } finally {
        // Failure atomicity for the live driver: every successfully inserted
        // row is kicked even if a later candidate's DB/relay work fails.
        kickProjectLoops(
          c,
          projectId,
          started.map((run) => run.runId),
          perFile,
        )
      }
      return c.json({
        scope: "project",
        scopeGroup,
        started,
        skipped,
        totalCandidates: candidates.length,
        deferred: {
          count: deferredCount,
          reason: deferredCount > 0 ? "batch_limit" : null,
        },
        truncated: deferredCount > 0,
      }, 201)
    }

    // ── Single-file start ──
    if (!body.fileId) {
      const { body: err, status } = errorJson("validation_failed", "fileId is required", 400)
      return c.json(err, status)
    }
    const created = await createRun(c.env.AQUILLA_PG, {
      projectId,
      fileId: body.fileId,
      ...lane,
      initiatedBy: user.username,
      roleSnapshot,
      ...(body.anchorCellId ? { anchorCellId: body.anchorCellId } : {}),
      ...(body.translateEverything ? { spanAllowance: null } : {}),
    })
    if (created.status === "active_exists") {
      const { body: err, status } = errorJson(
        "run_exists",
        "a contextual run is already active for this file",
        409,
        { runId: created.runId },
      )
      return c.json(err, status)
    }

    await recordRunCreated(c.env.AQUILLA_PG, created.run)
    try {
      await notifySyncWorkerOfContextualActivity(c.env, projectId, runStateFrame(created.run))
    } catch (err) {
      console.warn(`[contextual] start notify failed for run ${created.run.id}:`, err)
    }
    kickLoop(c, projectId, created.run.id)
    return c.json({ runId: created.run.id, run: created.run }, 201)
  },
)

/**
 * Serve a poll endpoint from the isolate read cache (lib/contextual/read-cache).
 * Runs AFTER the role gate — the cached body is project-scoped, never
 * user-scoped, so the gate is the only per-user work on a hit. A matching
 * `If-None-Match` answers 304 with no body; the SPA transport retains the
 * last body per URL and replays it. `no-store` keeps the browser's own HTTP
 * cache out of the loop so the conditional round-trip is explicit.
 */
/** 400 when a lane id is not a target lane; 403 when the read wall hides it. */
async function laneAccessResponse(
  c: Context<AuthHonoEnv>,
  projectId: string,
  roleLevel: number,
  lane: LaneRef,
): Promise<Response | null> {
  if (lane.laneId) {
    const resolved = await resolveLane(c.env.AQUILLA_PG, projectId, lane)
    if (!resolved.laneId) {
      const { body, status } = errorJson(
        "validation_failed",
        "That lane is not a target lane on this project.",
        400,
      )
      return c.json(body, status)
    }
  }
  const user = c.get("user")
  const allowed = await callerMayReadLane(
    c.env.AQUILLA_PG,
    c.env.LANE_READ_WALL,
    projectId,
    user.id,
    roleLevel,
    lane,
  )
  if (!allowed) {
    const { body, status } = errorJson(
      "permission_denied",
      "you do not have access to that lane",
      403,
    )
    return c.json(body, status)
  }
  return null
}

/**
 * The lane a request is about (AQU-1610). `?laneId=` is the lane's identity
 * and wins; `?targetLang=` is the legacy tag older clients still send, and
 * goes away with AQU-1613. Absent means the project's former default lane
 * (tag `''`), which is what every single-lane caller has always meant.
 */
function laneFromQuery(c: Context<AuthHonoEnv>): LaneRef {
  const laneId = (c.req.query("laneId") ?? "").trim()
  return laneId ? { laneId } : { targetLang: c.req.query("targetLang") ?? "" }
}

/** Cache-key spelling of a {@link LaneRef}: the two forms must not collide. */
function laneCacheKey(lane: LaneRef): string {
  return lane.laneId ? `id:${lane.laneId}` : `tag:${lane.targetLang ?? ""}`
}

async function cachedPollJson(
  c: Context<AuthHonoEnv>,
  projectId: string,
  scope: string,
  compute: () => Promise<unknown>,
): Promise<Response> {
  const cached = await getCachedContextualRead(projectId, scope, compute)
  c.header("ETag", cached.etag)
  c.header("Cache-Control", "no-store")
  if (c.req.header("If-None-Match") === cached.etag) return c.body(null, 304)
  return c.body(cached.body, 200, { "Content-Type": "application/json" })
}

/**
 * Readiness cell counts for ONE lane: a full-project `cells` self-join. Off
 * the poll hot path — cached per (project, lane) for
 * CONTEXTUAL_READINESS_TTL_MS.
 *
 * AQU-1610: the target side joins on `lane_id`, not on `target_lang = ''`, and
 * the cache key carries the lane. Keyed on the tag, every lane was handed the
 * former default lane's numbers: a second language with nothing translated
 * read as "plenty of validated examples, little work left", which is exactly
 * the wrong advice at the moment someone starts drafting it. The source side
 * drops its `target_lang = ''` too — a source row is `side = 'source'`,
 * whatever its lane.
 */
async function readinessCellCounts(
  db: AquillaDb,
  projectId: string,
  lane: LaneRef,
  r2?: ManifestR2Bucket,
): Promise<{ validated: number; untranslated: number }> {
  const { laneId } = await resolveLane(db, projectId, lane)
  return getCachedContextualReadiness(`${projectId}\u0000${laneId ?? ""}`, async () => {
    const counts = await db
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE t.validated = 1 AND COALESCE(t.value,'') <> '') AS validated,
                COUNT(*) FILTER (WHERE COALESCE(t.value,'') = '') AS untranslated
           FROM cells s
           LEFT JOIN cells t
             ON t.project_id = s.project_id AND t.file_id = s.file_id
            AND t.cell_id = s.cell_id AND t.side = 'target' AND t.lane_id = ?
          WHERE s.project_id = ? AND s.side = 'source'
            -- AQU-1424: a parked cell is not untranslated work waiting for
            -- autopilot, so it leaves both of these counts.
            AND ${visibleSourceSql('s')}
            -- AQU-2459: a virtual file is counted whole from its manifest
            -- below, so its edited lines' rows must not count here too.
            AND NOT EXISTS (SELECT 1 FROM files vf
                             WHERE vf.project_id = s.project_id AND vf.id = s.file_id
                               AND vf.source_virtual)`,
      )
      .bind(laneId, projectId)
      .first<{ validated: number; untranslated: number }>()
    let validated = Number(counts?.validated ?? 0)
    let untranslated = Number(counts?.untranslated ?? 0)
    if (r2) {
      const vFiles = await loadProjectVirtualSourceFiles(db, r2, projectId)
      if (vFiles.length > 0) {
        const vFileIds = vFiles.map((vf) => vf.head.fileId)
        const ph = vFileIds.map(() => "?").join(", ")
        const tRes = await db
          .prepare(
            `SELECT file_id, cell_id, value, validated
               FROM cells
              WHERE project_id = ? AND side = 'target' AND lane_id = ?
                AND file_id IN (${ph})`,
          )
          .bind(projectId, laneId, ...vFileIds)
          .all<{ file_id: string; cell_id: string; value: string; validated: number }>()
        const tByKey = new Map(
          (tRes.results ?? []).map((t) => [`${t.file_id}\0${t.cell_id}`, t]),
        )
        for (const vf of vFiles) {
          for (const s of vf.rows) {
            if (s.hidden_at != null || s.tombstoned_at != null) continue
            const t = tByKey.get(`${vf.head.fileId}\0${s.cell_id}`)
            if (t && Number(t.validated) === 1 && t.value.trim() !== "") validated += 1
            else if (!t || t.value === "") untranslated += 1
          }
        }
      }
    }
    return { validated, untranslated }
  })
}

// GET /:projectId/contextual/overview — project-wide autopilot rollup for the
// PM surface (VIEWER: read-only observability, not a control).
contextual.get("/:projectId/contextual/overview", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res
  // The rollup itself spans every lane; readiness advises about ONE, so it
  // reads the lane the caller asked about (AQU-1610).
  const lane = laneFromQuery(c)
  const laneDenied = await laneAccessResponse(c, projectId, gate.level, lane)
  if (laneDenied) return laneDenied
  return cachedPollJson(c, projectId, `overview?lane=${laneCacheKey(lane)}`, async () => {
    const summary = await getProjectAutopilotSummary(c.env.AQUILLA_PG, projectId)

    // What autopilot actually KNOWS about this project. A run with no brief, no
    // key terms and no validated examples still produces confident output — the
    // most expensive kind, because nothing looks wrong until a consultant reads
    // it, and the progress numbers say "staged" either way. Reporting the gaps
    // is the only way a PM finds out before spending the run.
    let readiness: ContextReadiness | null = null
    try {
      const context = await loadProjectContext(c.env.AQUILLA_PG, projectId, lane)
      const counts = await readinessCellCounts(c.env.AQUILLA_PG, projectId, lane, c.env.SNAPSHOTS)
      readiness = computeContextReadiness({
        context,
        validatedExamples: counts.validated,
        untranslatedCells: counts.untranslated,
      })
    } catch {
      // Readiness is advisory — never fail the rollup over it.
    }

    return { available: true, ...summary, ...(readiness ? { readiness } : {}) }
  })
})

/** Snapshot shape the pill hydrates from (mirrors run-store's expectations). */
function runSnapshot(
  run: ContextualRun,
  options: { proposedDrafts: number; activeDirections?: string[] },
) {
  const activeDirections = options.activeDirections ?? []
  return {
    runId: run.id,
    fileId: run.fileId,
    status: run.status,
    laneId: run.laneId,
    targetLang: run.targetLang,
    initiatedBy: run.initiatedBy,
    scopeGroup: run.scopeGroup,
    anchorCellId: run.anchorCellId,
    // Live phase/spanLabel arrive over the DO frame channel; the snapshot only
    // carries durable state, so these hydrate as null (never undefined — the
    // SPA run-store types them string | null).
    phase: null,
    spanLabel: null,
    activeDirections,
    done: run.doneSpans,
    total: run.totalSpans,
    failed: run.failedSpans,
    unitsSpent: run.unitsSpent,
    callsSpent: run.callsSpent,
    proposedDrafts: options.proposedDrafts,
    lastError: run.lastError,
    // AQU-1300 trust gate. `parked` alone cannot tell the user whether there is
    // more work, so the reason rides along: 'awaiting_input' renders "waiting
    // for you" with Continue / Translate everything, 'work_exhausted' renders
    // as finished. `spanAllowance: null` is unlimited ("translate everything").
    spanAllowance: run.spanAllowance,
    parkReason: run.parkReason,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  }
}

// GET /:projectId/contextual/runs?fileId= — snapshot (VIEWER: read-only).
contextual.get("/:projectId/contextual/runs", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res

  const fileId = c.req.query("fileId")
  if (!fileId) {
    const limitRaw = c.req.query("limit")
    const limit = limitRaw === undefined
      ? CONTEXTUAL_RUN_LIST_DEFAULT_LIMIT
      : Number(limitRaw)
    if (!Number.isInteger(limit) || limit < 1 || limit > CONTEXTUAL_RUN_LIST_MAX_LIMIT) {
      const { body, status } = errorJson(
        "validation_failed",
        `limit must be an integer from 1 to ${CONTEXTUAL_RUN_LIST_MAX_LIMIT}`,
        400,
      )
      return c.json(body, status)
    }
    const beforeCreatedAt = c.req.query("beforeCreatedAt")
    const beforeRunId = c.req.query("beforeRunId")
    if ((beforeCreatedAt && !beforeRunId) || (!beforeCreatedAt && beforeRunId)) {
      const { body, status } = errorJson(
        "validation_failed",
        "beforeCreatedAt and beforeRunId must be supplied together",
        400,
      )
      return c.json(body, status)
    }
    if (beforeCreatedAt && !Number.isFinite(Date.parse(beforeCreatedAt))) {
      const { body, status } = errorJson("validation_failed", "beforeCreatedAt is invalid", 400)
      return c.json(body, status)
    }
    const proposedOnlyRaw = c.req.query("proposedOnly")
    if (proposedOnlyRaw !== undefined && !["true", "false"].includes(proposedOnlyRaw)) {
      const { body, status } = errorJson("validation_failed", "proposedOnly must be true or false", 400)
      return c.json(body, status)
    }
    const page = await listRuns(c.env.AQUILLA_PG, projectId, {
      limit,
      proposedOnly: proposedOnlyRaw === "true",
      ...(beforeCreatedAt && beforeRunId
        ? { before: { createdAt: beforeCreatedAt, runId: beforeRunId } }
        : {}),
    })
    return c.json({
      available: true,
      runs: page.runs.map((run) => runSnapshot(run, { proposedDrafts: run.proposedDrafts })),
      truncated: page.truncated,
      nextCursor: page.nextCursor,
    })
  }
  const lane = laneFromQuery(c)
  const laneDenied = await laneAccessResponse(c, projectId, gate.level, lane)
  if (laneDenied) return laneDenied
  return cachedPollJson(c, projectId, `runs?fileId=${fileId}&lane=${laneCacheKey(lane)}`, async () => {
    const active = await getActiveRun(c.env.AQUILLA_PG, projectId, fileId, lane)
    const latest = active
      ? null
      : (await listRuns(c.env.AQUILLA_PG, projectId, { fileId, ...lane, limit: 1 })).runs[0] ?? null
    const run = active ?? latest
    const steering = run
      ? await readUnconsumedSteering(c.env.AQUILLA_PG, { projectId, fileId, runId: run.id })
      : []
    const [draftCounts, runDraftCounts] = await Promise.all([
      countDrafts(c.env.AQUILLA_PG, projectId, fileId, lane),
      run
        ? countDraftsByRun(c.env.AQUILLA_PG, projectId, run.id)
        : Promise.resolve({ proposed: 0, applied: 0, rejected: 0, superseded: 0 }),
    ])
    const activeDirections = steering.filter((s) => s.kind === "direction").map((s) => s.body)
    return {
      available: true,
      run: run
        ? runSnapshot(run, { activeDirections, proposedDrafts: runDraftCounts.proposed })
        : null,
      // Kept at the top level too for consumers that never look inside `run`.
      activeDirections,
      draftCounts,
    }
  })
})

// GET /:projectId/contextual/runs/:runId/traces?spanId= — prompt and reply of
// each model call (VIEWER), oldest first, for the Team step inspector. Rows
// expire after 30 days, so an older run answers with an empty list.
contextual.get("/:projectId/contextual/runs/:runId/traces", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const runId = c.req.param("runId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res

  const run = await getRun(c.env.AQUILLA_PG, runId)
  if (!run || run.projectId !== projectId) {
    const { body, status } = errorJson("not_found", `run ${runId} not found`, 404)
    return c.json(body, status)
  }
  const spanId = c.req.query("spanId") || undefined
  // AQU-1690: ?label=bible-facts lists one kind of row (the inspector's facts).
  const label = c.req.query("label") || undefined
  if (label !== undefined && !/^[a-z0-9:_-]{1,64}$/.test(label)) {
    const { body, status } = errorJson("validation_failed", "label must be 1 to 64 of a-z 0-9 : _ -", 400)
    return c.json(body, status)
  }
  const limitRaw = c.req.query("limit")
  const limit = limitRaw === undefined ? TRACE_LIST_LIMIT : Number(limitRaw)
  if (!Number.isInteger(limit) || limit < 1 || limit > TRACE_LIST_LIMIT) {
    const { body, status } = errorJson(
      "validation_failed",
      `limit must be an integer from 1 to ${TRACE_LIST_LIMIT}`,
      400,
    )
    return c.json(body, status)
  }
  const result = await listRunTraces(c.env.AQUILLA_PG, {
    projectId,
    runId,
    limit,
    ...(spanId ? { spanId } : {}),
    ...(label ? { label } : {}),
    // AQU-1690: shadow-mode Jev answers (Jev and metrics rows) are for maintainers only.
    maintainer: gate.level >= ROLE.MAINTAINER,
  })
  return c.json(result)
})

// GET /:projectId/contextual/runs/:runId/activity — durable inspector bundle
// (VIEWER). Events are the latest bounded tail in chronological order;
// evidence rows are likewise capped and make truncation explicit.
contextual.get("/:projectId/contextual/runs/:runId/activity", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const runId = c.req.param("runId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res

  const run = await getRun(c.env.AQUILLA_PG, runId)
  if (!run || run.projectId !== projectId) {
    const { body, status } = errorJson("not_found", `run ${runId} not found`, 404)
    return c.json(body, status)
  }

  const evidenceLimit = CONTEXTUAL_EVENT_LIST_LIMIT
  const draftStatusRaw = c.req.query("draftStatus")
  const draftStatuses = ["proposed", "applied", "rejected", "superseded"] as const
  if (draftStatusRaw !== undefined && !(draftStatuses as readonly string[]).includes(draftStatusRaw)) {
    const { body, status } = errorJson("validation_failed", "draftStatus is invalid", 400)
    return c.json(body, status)
  }
  const draftStatus = draftStatusRaw as typeof draftStatuses[number] | undefined
  const draftLimitRaw = c.req.query("draftLimit")
  const draftLimit = draftLimitRaw === undefined ? evidenceLimit : Number(draftLimitRaw)
  if (!Number.isInteger(draftLimit) || draftLimit < 1 || draftLimit > evidenceLimit) {
    const { body, status } = errorJson(
      "validation_failed",
      `draftLimit must be an integer from 1 to ${evidenceLimit}`,
      400,
    )
    return c.json(body, status)
  }
  const draftBeforeCreatedAt = c.req.query("draftBeforeCreatedAt")
  const draftBeforeId = c.req.query("draftBeforeId")
  if ((draftBeforeCreatedAt && !draftBeforeId) || (!draftBeforeCreatedAt && draftBeforeId)) {
    const { body, status } = errorJson(
      "validation_failed",
      "draftBeforeCreatedAt and draftBeforeId must be supplied together",
      400,
    )
    return c.json(body, status)
  }
  if (draftBeforeCreatedAt && !Number.isFinite(Date.parse(draftBeforeCreatedAt))) {
    const { body, status } = errorJson("validation_failed", "draftBeforeCreatedAt is invalid", 400)
    return c.json(body, status)
  }
  const scope = `activity:${runId}?draftStatus=${draftStatus ?? ""}&draftLimit=${draftLimit}` +
    `&draftBeforeCreatedAt=${draftBeforeCreatedAt ?? ""}&draftBeforeId=${draftBeforeId ?? ""}`
  return cachedPollJson(c, projectId, scope, async () => {
    const [activity, briefRows, draftPage, runDraftCounts] = await Promise.all([
      listContextualRunEvents(c.env.AQUILLA_PG, { projectId, runId, limit: evidenceLimit }),
      listSceneBriefsByRun(c.env.AQUILLA_PG, projectId, runId, evidenceLimit + 1),
      listDraftPageByRun(c.env.AQUILLA_PG, projectId, runId, {
        limit: draftLimit,
        ...(draftStatus ? { status: draftStatus } : {}),
        ...(draftBeforeCreatedAt && draftBeforeId
          ? { before: { createdAt: draftBeforeCreatedAt, draftId: draftBeforeId } }
          : {}),
      }),
      countDraftsByRun(c.env.AQUILLA_PG, projectId, runId),
    ])
    const briefsTruncated = briefRows.length > evidenceLimit
    const truncatedCollections = {
      events: activity.truncated,
      sceneBriefs: briefsTruncated,
      drafts: draftPage.truncated,
    }
    const sceneBriefs = briefsTruncated ? briefRows.slice(-evidenceLimit) : briefRows
    let labelled = {
      events: activity.events,
      sceneBriefs,
      drafts: draftPage.drafts,
    }
    try {
      const cells = await loadCellDisplayIndex(c.env.AQUILLA_PG, projectId, run.fileId, c.env.SNAPSHOTS)
      labelled = decorateActivityLabels(labelled, cells)
    } catch (err) {
      console.warn(`[contextual] activity label lookup failed for run ${runId}:`, err)
    }
    return {
      run: runSnapshot(run, { proposedDrafts: runDraftCounts.proposed }),
      events: labelled.events,
      sceneBriefs: labelled.sceneBriefs,
      drafts: labelled.drafts,
      draftCounts: runDraftCounts,
      draftNextCursor: draftPage.nextCursor,
      truncated: Object.values(truncatedCollections).some(Boolean),
      truncatedCollections,
    }
  })
})

// POST /:projectId/contextual/runs/:runId/pause|resume|terminate — guarded
// transitions (CONTRIBUTOR). Resume re-kicks the tick loop.
contextual.post("/:projectId/contextual/runs/:runId/:action", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const runId = c.req.param("runId") ?? ""
  const action = c.req.param("action") ?? ""
  // AQU-1300: `continue` and `continue-all` are the two actions offered on a
  // run parked `awaiting_input`. Both are resumes that first buy budget —
  // `continue` a batch, `continue-all` the whole remaining scope.
  if (!["pause", "resume", "terminate", "continue", "continue-all"].includes(action)) {
    const { body, status } = errorJson("not_found", `unknown action "${action}"`, 404)
    return c.json(body, status)
  }
  const gate = await requireWriteRole(c, projectId, ROLE.CONTRIBUTOR, "control an Autopilot run")
  if (!gate.ok) return gate.res

  // AQU-1050 — retries. `resume`, `continue` and `continue-all` all put the
  // run back to work, so they are admission by another name and ride the
  // release flag. `pause` and `terminate` deliberately do NOT: they are the
  // only way to bring an in-flight run to rest, and a project that has just
  // switched Autopilot off is exactly when someone needs them.
  if (action === "resume" || action === "continue" || action === "continue-all") {
    const released = await requireAutopilotReleased(c, projectId)
    if (!released.ok) return released.res
  }

  const run = await getRun(c.env.AQUILLA_PG, runId)
  if (!run || run.projectId !== projectId) {
    const { body, status } = errorJson("not_found", `run ${runId} not found`, 404)
    return c.json(body, status)
  }

  // Grant BEFORE the transition to running: the tick gate reads the allowance
  // at the span edge, and a driver kicked against a still-zero budget would
  // park again before the grant landed. No cap — the user asked for this batch
  // in so many words, which is exactly what the incidental-input cap is not.
  if (action === "continue" || action === "continue-all") {
    await grantSpanAllowance(c.env.AQUILLA_PG, runId, {
      spans: CONTINUE_BATCH_SPANS,
      unlimited: action === "continue-all",
    })
  }

  const result =
    action === "pause"
      ? await requestPause(c.env.AQUILLA_PG, runId)
      : action === "terminate"
        ? await terminateRun(c.env.AQUILLA_PG, runId)
        : await resumeRun(c.env.AQUILLA_PG, runId)
  if (result.status === "not_found") {
    const { body, status } = errorJson("not_found", `run ${runId} not found`, 404)
    return c.json(body, status)
  }
  if (result.status === "invalid_state") {
    const { body, status } = errorJson(
      "invalid_state",
      `cannot ${action} a ${result.current} run`,
      409,
      { current: result.current },
    )
    return c.json(body, status)
  }

  await publishRunStateOutsideTick(c.env, c.env.AQUILLA_PG, projectId, result.run)
  if (action === "resume" || action === "continue" || action === "continue-all") {
    kickLoop(c, projectId, runId)
  }
  const draftCounts = await countDraftsByRun(c.env.AQUILLA_PG, projectId, runId)
  return c.json({ run: runSnapshot(result.run, { proposedDrafts: draftCounts.proposed }) })
})

const steeringSchema = z.object({
  kind: z.enum(["direction", "refresh_span", "note"]),
  body: z.string().min(1),
  fileId: z.string().optional(),
  runId: z.string().optional(),
})

/** Statuses a conversationally typed stop applies to. `parked` is deliberately
 *  absent (AQU-1299): a parked run has nothing left to do, and the bug being
 *  fixed is precisely that a message typed at one used to wake it. A stop there
 *  changes nothing — least of all resumes it. */
const COMPOSER_STOPPABLE: ContextualRunStatus[] = ["running", "pausing", "paused", "waiting"]

/**
 * A composer message the classifier read as a run command (AQU-1299). Routes to
 * the SAME guarded transitions the Pause/Stop buttons use, records the command
 * in durable activity so the human can see it was honoured, and — the point of
 * the fix — never appends steering and never wakes a parked run.
 */
async function applyComposerRunCommand(
  c: Context<AuthHonoEnv>,
  projectId: string,
  target: ContextualRun,
  intent: Exclude<RunCommandIntent, "direction">,
): Promise<Response> {
  await appendActivitySafely(c.env.AQUILLA_PG, {
    runId: target.id,
    projectId,
    fileId: target.fileId,
    kind: "run_command",
    status: "queued",
    details: { command: intent },
  })

  const result =
    intent === "pause"
      ? await requestPause(c.env.AQUILLA_PG, target.id)
      : await transitionRun(c.env.AQUILLA_PG, target.id, COMPOSER_STOPPABLE, "terminated")

  // `invalid_state` is the ordinary outcome here, not an error: the human typed
  // "stop" at a run that had already stopped. Report it as an unapplied command
  // rather than a 409 the composer would have to render as a failure.
  const applied = result.status === "ok"
  if (result.status === "ok") {
    await publishRunStateOutsideTick(c.env, c.env.AQUILLA_PG, projectId, result.run)
  }
  invalidateContextualReads(projectId)

  const run = result.status === "ok" ? result.run : await getRun(c.env.AQUILLA_PG, target.id)
  const draftCounts = await countDraftsByRun(c.env.AQUILLA_PG, projectId, target.id)
  return c.json({
    command: intent,
    applied,
    ...(run ? { run: runSnapshot(run, { proposedDrafts: draftCounts.proposed }) } : {}),
  })
}

// POST /:projectId/contextual/steering — append steering (CONTRIBUTOR). A
// parked run on the target file wakes and re-kicks so the steering applies.
contextual.post(
  "/:projectId/contextual/steering",
  authMiddleware,
  zValidator("json", steeringSchema),
  async (c) => {
    const projectId = c.req.param("projectId") ?? ""
    const gate = await requireWriteRole(c, projectId, ROLE.CONTRIBUTOR, "steer an Autopilot run")
    if (!gate.ok) return gate.res

    const user = c.get("user")
    const body = c.req.valid("json")
    const target = body.runId
      ? await getRun(c.env.AQUILLA_PG, body.runId)
      : body.fileId
        ? await getActiveRun(c.env.AQUILLA_PG, projectId, body.fileId)
        : null
    // AQU-1299: "stop"/"pause" typed here controls the run instead of steering
    // it. The classifier is the same module the composer runs, so client and
    // server always agree; the server check is what protects every other
    // caller of this route (and is why a command can never become a direction
    // even if a client skips its own fast path).
    const intent = body.kind === "direction" ? classifyRunCommandIntent(body.body) : "direction"
    if (intent !== "direction") {
      if (target && target.projectId === projectId) {
        return applyComposerRunCommand(c, projectId, target, intent)
      }
      // Nothing to command — but "stop" must still never be recorded as a
      // drafting direction for whatever run comes next.
      return c.json({ command: intent, applied: false })
    }

    // AQU-1050 — mutations. Checked AFTER the command fast-path above, so a
    // "stop" typed into the composer of a project whose flag just went off
    // still stops the run. Everything past here queues work for the agent.
    const releasedToSteer = await requireAutopilotReleased(c, projectId)
    if (!releasedToSteer.ok) return releasedToSteer.res

    if (body.kind === "refresh_span") {
      const brief = await getSceneBrief(c.env.AQUILLA_PG, body.body.trim())
      if (
        !target ||
        target.projectId !== projectId ||
        (body.fileId !== undefined && body.fileId !== target.fileId) ||
        !brief ||
        brief.projectId !== projectId ||
        brief.fileId !== target.fileId ||
        brief.laneId !== target.laneId
      ) {
        const { body: err, status } = errorJson(
          "validation_failed",
          "refresh_span must reference a scene brief from the target run's file and language lane",
          400,
        )
        return c.json(err, status)
      }
    }
    const result = await appendSteering(c.env.AQUILLA_PG, {
      projectId,
      fileId: body.fileId ?? null,
      runId: body.runId ?? null,
      kind: body.kind,
      body: body.body,
      createdBy: user.username,
    })
    if (result.status === "validation_failed") {
      const { body: err, status } = errorJson("validation_failed", result.message, 400)
      return c.json(err, status)
    }

    // Wake a parked run so the new steering is consumed promptly.
    let woken: string | null = null
    if (target && target.projectId === projectId) {
      await appendActivitySafely(c.env.AQUILLA_PG, {
        runId: target.id,
        projectId,
        fileId: target.fileId,
        kind: "steering_queued",
        status: "queued",
        details: { steeringId: result.entry.id, steeringKind: result.entry.kind },
      })
    }
    if (target && target.projectId === projectId && target.status === "parked") {
      // AQU-1300: steering is human input, so it buys a span — but exactly one,
      // capped like any other incidental input. Waking a parked run without
      // this would be the hole in the whole gate: "go a bit warmer" would
      // restart an unlimited walk through the book. A `note` is an annotation
      // rather than an instruction to act, so it wakes nothing it did not buy.
      if (result.entry.kind !== "note") {
        await grantSpanAllowance(c.env.AQUILLA_PG, target.id, {
          spans: INPUT_GRANT_SPANS,
          cap: INPUT_GRANT_CAP,
        })
      }
      const resumed = await resumeRun(c.env.AQUILLA_PG, target.id)
      if (resumed.status === "ok") {
        woken = target.id
        await publishRunStateOutsideTick(c.env, c.env.AQUILLA_PG, projectId, resumed.run)
        kickLoop(c, projectId, target.id)
      }
    }
    // Steering changes `activeDirections`/activity without a frame unless it
    // wakes a parked run — invalidate unconditionally.
    invalidateContextualReads(projectId)
    return c.json({ steering: result.entry, ...(woken ? { wokeRunId: woken } : {}) }, 201)
  },
)

// POST /:projectId/contextual/react-check — run the react watcher for this
// project NOW (CONTRIBUTOR, same floor as steering: it starts translation work
// product). The 5-minute cron does the same sweep unattended; this is the
// "check for updates now" affordance, so the answer is always the sweep's own
// report — what it started and why it skipped everything else.
contextual.post("/:projectId/contextual/react-check", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const gate = await requireWriteRole(c, projectId, ROLE.CONTRIBUTOR, "start a react check")
  if (!gate.ok) return gate.res
  // AQU-1050 — subsequent AI work, on demand. `reactCheckProject` refuses a
  // disabled project on its own (that is what covers the cron), but the route
  // answers before it so the client gets the flag's own 409 rather than a 200
  // carrying a skip reason it would have to parse.
  const released = await requireAutopilotReleased(c, projectId)
  if (!released.ok) return released.res

  const result = await reactCheckProject(c.env, projectId, {
    startRun: startReactionRun,
    wakeRun: wakeReactionRun,
  })
  // Same background-driver contract as kickLoop: the reaction runs keep
  // ticking after this Response, and _test.lastLoop is the seam tests await.
  _test.lastLoop = result.done
  try {
    c.executionCtx.waitUntil(result.done)
  } catch {
    void result.done.catch(() => {})
  }
  return c.json({ reactions: result.reactions, questions: result.questions, skipped: result.skipped })
})

// GET /:projectId/contextual/drafts?fileId=&status=&laneId= — staged drafts
// (VIEWER). `?targetLang=` is still accepted as the legacy tag (AQU-1610).
contextual.get("/:projectId/contextual/drafts", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res
  const fileId = c.req.query("fileId")
  if (!fileId) {
    const { body, status } = errorJson("validation_failed", "fileId is required", 400)
    return c.json(body, status)
  }
  const statusParam = c.req.query("status")
  if (statusParam && !["proposed", "applied", "rejected", "superseded"].includes(statusParam)) {
    const { body, status } = errorJson("validation_failed", `unknown status "${statusParam}"`, 400)
    return c.json(body, status)
  }
  const lane = laneFromQuery(c)
  const laneDenied = await laneAccessResponse(c, projectId, gate.level, lane)
  if (laneDenied) return laneDenied
  const drafts = await listDrafts(
    c.env.AQUILLA_PG,
    projectId,
    fileId,
    statusParam as "proposed" | "applied" | "rejected" | "superseded" | undefined,
    lane,
  )
  return c.json({ drafts })
})

const reviewSchema = z.object({ action: z.enum(["applied", "rejected"]) })

// POST /:projectId/contextual/drafts/:draftId/review — rejection handshake and
// rolling-client compatibility (CONTRIBUTOR). Current clients let the winning
// target projection mark acceptance; an older `applied` report is acknowledged
// only after that exact text is already authoritative in the owning lane.
contextual.post(
  "/:projectId/contextual/drafts/:draftId/review",
  authMiddleware,
  zValidator("json", reviewSchema),
  async (c) => {
    const projectId = c.req.param("projectId") ?? ""
    const draftId = c.req.param("draftId") ?? ""
    const gate = await requireWriteRole(c, projectId, ROLE.CONTRIBUTOR, "review an Autopilot draft")
    if (!gate.ok) return gate.res

    const user = c.get("user")
    const { action } = c.req.valid("json")
    // Project scoping: never review across projects through a guessed id.
    const scoped = await c.env.AQUILLA_PG
      .prepare("SELECT project_id FROM contextual_drafts WHERE id = ?")
      .bind(draftId)
      .first<{ project_id: string }>()
    if (!scoped || scoped.project_id !== projectId) {
      const { body, status } = errorJson("not_found", `draft ${draftId} not found`, 404)
      return c.json(body, status)
    }
    const result = await reviewDraft(c.env.AQUILLA_PG, {
      id: draftId,
      action,
      reviewedBy: user.username,
    })
    if (result.status === "not_found") {
      const { body, status } = errorJson("not_found", `draft ${draftId} not found`, 404)
      return c.json(body, status)
    }
    if (result.status === "not_projected") {
      const { body, status } = errorJson(
        "not_projected",
        "The target commit has not been applied yet. Wait for sync to finish, then retry.",
        409,
      )
      return c.json(body, status)
    }
    if (result.status === "invalid_state") {
      const { body, status } = errorJson(
        "invalid_state",
        `draft is ${result.current}, only proposed drafts can be reviewed`,
        409,
        { current: result.current },
      )
      return c.json(body, status)
    }
    if (result.status === "already") {
      return c.json({ draft: result.draft })
    }
    await appendActivitySafely(c.env.AQUILLA_PG, {
      runId: result.draft.runId,
      projectId,
      fileId: result.draft.fileId,
      kind: "draft_reviewed",
      status: result.draft.status === "applied" ? "applied" : "rejected",
      details: {
        draftId: result.draft.id,
        cellId: result.draft.cellId,
        outcome: result.draft.status === "applied" ? "applied" : "rejected",
      },
    })
    // AQU-1300: reviewing a draft is the input the trust gate is waiting for.
    // Approving, editing, or rejecting all say the same thing — a human looked
    // at what Autopilot produced — so each buys one more span, up to the
    // incidental cap, and wakes the run that staged it.
    //
    // Only from `parked`/`awaiting_input`. A `work_exhausted` run has nothing
    // to resume, and a `paused` run was stopped on purpose: reviewing its
    // backlog must not restart it behind the user's back.
    const owningRun = await getRun(c.env.AQUILLA_PG, result.draft.runId)
    if (owningRun && owningRun.projectId === projectId) {
      await grantSpanAllowance(c.env.AQUILLA_PG, owningRun.id, {
        spans: INPUT_GRANT_SPANS,
        cap: INPUT_GRANT_CAP,
      })
      if (owningRun.status === "parked" && owningRun.parkReason === "awaiting_input") {
        const resumed = await resumeRun(c.env.AQUILLA_PG, owningRun.id)
        if (resumed.status === "ok") {
          await publishRunStateOutsideTick(c.env, c.env.AQUILLA_PG, projectId, resumed.run)
          kickLoop(c, projectId, owningRun.id)
        }
      }
    }
    // No live frame carries a review decision — drop the cached polls by hand.
    invalidateContextualReads(projectId)
    return c.json({ draft: result.draft })
  },
)


// ── Segmentation ────────────────────────────────────────────────────────────
//
// One row per file, no target_lang: segmentation is a property of the SOURCE,
// so every language lane of a file reads the same boundaries.
//
// The GET returns the EFFECTIVE segmentation, not just the stored setting —
// resolved through the same `resolveSpanSeeds` the run itself calls, so the
// preview a translator approves is the segmentation the autopilot will use.
// A preview computed by a second, parallel implementation would drift, and it
// would drift silently.

/** Preview spans returned inline. A long book segments into a few hundred;
 *  the count is always exact, the list is a sample. */
const SEGMENTATION_PREVIEW_LIMIT = 60

function parseSegmentationPreviewQuery(
  strategy: string | undefined,
  fixedSizeRaw: string | undefined,
): SegmentationPreviewQuery | { error: string } | undefined {
  if (!strategy) return undefined
  if (strategy !== "auto" && strategy !== "fixed") {
    return { error: "strategy must be auto or fixed" }
  }
  if (strategy === "auto") return { strategy: "auto" }
  const fixedSize = Number.parseInt(fixedSizeRaw ?? "", 10)
  if (!Number.isFinite(fixedSize) || fixedSize < MIN_SEGMENT_SIZE || fixedSize > MAX_SEGMENT_SIZE) {
    return { error: `fixedSize must be between ${MIN_SEGMENT_SIZE} and ${MAX_SEGMENT_SIZE}` }
  }
  return { strategy: "fixed", fixedSize }
}

function spanExcerpt(startCellId: string, pairs: { cellId: string; source: string }[]): string {
  const source = pairs.find((pair) => pair.cellId === startCellId)?.source ?? ""
  return source.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120)
}

const segmentationBoundarySchema = z.object({
  startCellId: z.string().min(1),
  endCellId: z.string().min(1),
  title: z.string().optional(),
  gist: z.string().optional(),
  depth: z.number().optional(),
})

const segmentationSchema = z
  .object({
    strategy: z.enum(["auto", "fixed", "explicit"]),
    fixedSize: z.number().optional(),
    boundaries: z.array(segmentationBoundarySchema).max(MAX_BOUNDARIES).optional(),
    note: z.string().max(MAX_NOTE_CHARS).optional(),
  })
  .strict()

contextual.get("/:projectId/contextual/segmentation", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res
  const fileId = c.req.query("fileId")
  if (!fileId) {
    const { body, status } = errorJson("validation_failed", "fileId is required", 400)
    return c.json(body, status)
  }

  const preview = parseSegmentationPreviewQuery(c.req.query("strategy"), c.req.query("fixedSize"))
  if (preview && "error" in preview) {
    const { body, status } = errorJson("validation_failed", preview.error, 400)
    return c.json(body, status)
  }

  const db = c.env.AQUILLA_PG
  const [segmentation, pairs] = await Promise.all([
    getFileSegmentation(db, projectId, fileId),
    selectCellPairs(db, projectId, { fileId, targetLang: "", r2: c.env.SNAPSHOTS }),
  ])
  const seeds = await resolveSpanSeeds(db, projectId, fileId, pairs, preview, c.env.SNAPSHOTS)
  const order = new Map(pairs.map((p, i) => [p.cellId, i]))
  const spans = seeds.map((seed) => {
    const start = order.get(seed.startCellId)
    const end = order.get(seed.endCellId)
    const rawLabel = spanLabel(seed, pairs)
    return {
      startCellId: seed.startCellId,
      endCellId: seed.endCellId,
      seedSource: seed.seedSource,
      cellCount: start === undefined || end === undefined ? 0 : end - start + 1,
      label: rawLabel ? friendlyScriptureLabel(rawLabel) : rawLabel,
      excerpt: spanExcerpt(seed.startCellId, pairs),
    }
  })

  return c.json({
    segmentation,
    limits: { minSize: MIN_SEGMENT_SIZE, maxSize: MAX_SEGMENT_SIZE, maxBoundaries: MAX_BOUNDARIES },
    effective: {
      // Which branch actually produced these spans — 'explicit' means the
      // stored list was used, anything else means it was derived.
      seedSource: spans[0]?.seedSource ?? "chunk",
      spanCount: spans.length,
      cellCount: pairs.length,
      spans: spans.slice(0, SEGMENTATION_PREVIEW_LIMIT),
      truncated: spans.length > SEGMENTATION_PREVIEW_LIMIT,
    },
  })
})

// PUT — changing how a file is cut up changes what every future run drafts, so
// it sits at the same floor as the project's other structural settings.
contextual.put(
  "/:projectId/contextual/segmentation",
  authMiddleware,
  zValidator("json", segmentationSchema),
  async (c) => {
    const projectId = c.req.param("projectId") ?? ""
    const gate = await requireWriteRole(c, projectId, ROLE.PROJECT_LEAD, "change a project's segmentation")
    if (!gate.ok) return gate.res
    const fileId = c.req.query("fileId")
    if (!fileId) {
      const { body, status } = errorJson("validation_failed", "fileId is required", 400)
      return c.json(body, status)
    }

    const db = c.env.AQUILLA_PG
    const input = c.req.valid("json") as SegmentationInput
    // Explicit boundaries are checked against the file's real ordered cells;
    // 'auto'/'fixed' do not need them, so only pay for the read when they do.
    const orderedCellIds =
      input.strategy === "explicit"
        ? (await selectCellPairs(db, projectId, { fileId, targetLang: "", r2: c.env.SNAPSHOTS })).map((p) => p.cellId)
        : []
    const checked = validateSegmentationInput(input, orderedCellIds)
    if (!checked.ok) {
      const { body, status } = errorJson("validation_failed", checked.error, 400)
      return c.json(body, status)
    }

    const user = c.get("user")
    const segmentation = await setFileSegmentation(
      db,
      projectId,
      fileId,
      { ...checked.value, humanEdited: true },
      user.username ?? null,
    )
    return c.json({ segmentation })
  },
)

// POST /:projectId/contextual/segmentation/generate — have a fast-tier model
// find the passages, store them as an explicit boundary list.
//
// PROJECT_LEAD, and guarded like every other paid surface here: model
// allowlist, org credit cap, word cap — all BEFORE any tokens are spent.
//
// The pass proposes break points; `buildBoundaries` turns them into the
// segmentation, so contiguity and coverage are structural. The result still
// goes through `validateSegmentationInput` before it is stored: a generator
// writing straight to the table would be the one path into this row that skips
// the check every other path takes.
contextual.post(
  "/:projectId/contextual/segmentation/generate",
  authMiddleware,
  zValidator("json", z.object({ note: z.string().max(MAX_NOTE_CHARS).optional() }).strict()),
  async (c) => {
    const projectId = c.req.param("projectId") ?? ""
    const gate = await requireWriteRole(c, projectId, ROLE.PROJECT_LEAD, "generate a project's segmentation")
    if (!gate.ok) return gate.res
    const fileId = c.req.query("fileId")
    if (!fileId) {
      const { body, status } = errorJson("validation_failed", "fileId is required", 400)
      return c.json(body, status)
    }
    if (!c.env.OPENROUTER_API_KEY) {
      const { body, status } = errorJson("not_configured", "OPENROUTER_API_KEY is not configured", 500)
      return c.json(body, status)
    }

    const db = c.env.AQUILLA_PG
    const user = c.get("user")
    const { note } = c.req.valid("json")

    const settings = await getPlatformSettingsCached(c.env)
    const models = resolveContextualModels(c.env, settings)
    // The FAST tier is the whole point of this surface — guard the model it
    // will actually call, not the one the drafting pipeline uses.
    const guard = await runAiGuard(models.fast, user.id, db, c.env)
    if (!guard.ok) return c.json(guard.body, guard.status)

    let orgId = 0
    try {
      const projectRow = await db
        .prepare("SELECT org_id FROM projects WHERE id = ?")
        .bind(projectId)
        .first<{ org_id: number | null }>()
      orgId = projectRow?.org_id ?? 0
    } catch {
      /* best-effort — degrade to org 0 */
    }
    // AQU-2062: the one entitlement check (plan, key, platform spend ceiling
    // — AQU-1869). It reserves nothing itself: a metered pass reserves each
    // model call and retires the legacy guards for itself.
    const preflight = await admitPaidCall(c.env, { orgId, userId: user.id, projectId, rail: "llm", requestUrl: c.req.url })
    if (!preflight.ok) return c.json(preflight.body, preflight.status)
    let admit: PaidCallAdmit | undefined
    if (paidCallMeterMode(c.env, c.req.url) !== "off") {
      admit = paidCallAdmit(new AgentUsageMeter(c.env, { orgId, userId: user.id, projectId }))
    } else {
      const credit = await creditGuard(db, c.env, orgId, "agent")
      if (!credit.ok) {
        const { body: err, status } = errorJson(
          "credit_cap_exceeded",
          "Agent credit cap reached. Contact your org admin.",
          429,
          { reason: credit.reason },
        )
        return c.json(err, status)
      }
      const words = await wordGuard(db, orgId)
      if (!words.ok) return c.json(wordCapBody(words.reason), 429)
    }

    const pairs = await selectCellPairs(db, projectId, { fileId, targetLang: "", r2: c.env.SNAPSHOTS })
    if (pairs.length === 0) {
      const { body, status } = errorJson("validation_failed", "this file has no source cells", 400)
      return c.json(body, status)
    }

    const meter = makeCostMeter(c.env, db)
    const llm = makeLlmCall({
      url: resolveOpenRouterUrl(c.env),
      apiKey: preflight.apiKey,
      models,
      signal: c.req.raw.signal,
      ...(admit ? { admit } : {}),
      onUsage: (usage) => {
        meter.add({
          surface: "autopilot",
          runId: `segment:${fileId}`,
          projectId,
          kind: "llm",
          label: usage.label,
          tier: usage.tier,
          model: usage.model,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          costCents: usage.costCents,
          latencyMs: usage.latencyMs,
          ok: usage.ok,
        })
      },
    })

    let result: Awaited<ReturnType<typeof segmentWithModel>>
    try {
      result = await segmentWithModel({
        pairs,
        llm,
        ...(note ? { note } : {}),
      })
    } catch (err) {
      const reason = err instanceof Error ? err.message : ""
      if (reason === "usage_exhausted") {
        // The client contract for an exhausted allowance (spec §5.3).
        return c.json({ error: "ai_allowance_exhausted",
          message: "This workspace has used its available AI allowance. Try again after the weekly reset or update its plan." }, 402)
      }
      if (reason === "usage_unpriced" || reason === "usage_unavailable") {
        const { body, status } = errorJson("usage_accounting_unavailable", "Usage accounting is unavailable. Nothing was changed.", 503)
        return c.json(body, status)
      }
      console.error(`[contextual] segmentation pass failed for ${fileId}:`, err)
      const { body, status } = errorJson(
        "segmentation_failed",
        "The segmentation model could not be reached. Nothing was changed.",
        502,
      )
      return c.json(body, status)
    } finally {
      await meter.flush()
    }

    if (result.boundaries.length === 0) {
      const { body, status } = errorJson(
        "segmentation_failed",
        "The segmentation model returned nothing usable. Nothing was changed.",
        502,
      )
      return c.json(body, status)
    }

    const checked = validateSegmentationInput(
      {
        strategy: "explicit",
        boundaries: result.boundaries,
        generatedBy: "model",
        modelId: models.fast,
        ...(note ? { note } : {}),
      },
      pairs.map((p) => p.cellId),
    )
    if (!checked.ok) {
      // Structurally this should not happen — buildBoundaries constructs the
      // segments — so a failure here means a real defect, not bad model
      // output. Refuse rather than store something the run cannot trust.
      console.error(`[contextual] generated boundaries failed validation for ${fileId}: ${checked.error}`)
      const { body, status } = errorJson(
        "segmentation_failed",
        "The generated passages did not cover the file. Nothing was changed.",
        500,
      )
      return c.json(body, status)
    }

    // humanEdited stays false: a person ASKED for this, but did not author the
    // boundaries. The pin is what stops a later automated pass overwriting a
    // person's own division, and this is not one.
    const segmentation = await setFileSegmentation(db, projectId, fileId, checked.value, user.username ?? null)
    return c.json({
      segmentation,
      generated: { passageCount: result.boundaries.length, calls: result.calls, notes: result.notes },
    })
  },
)

export default contextual
