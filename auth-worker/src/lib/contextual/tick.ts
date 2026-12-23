// tick — the durable run engine's span-tick executor (design §8, slice D1).
//
// One tick = load the run from Postgres → honour pause/terminate → consume
// steering → derive/replay the span cursor → process EXACTLY ONE span through
// slice C's `runSpan` (real callbacks: proposeSceneBrief / lintSpanDraft /
// insertDrafts / OpenRouter fetch) → record the outcome in one guarded UPDATE.
//
// v1 design deviation (documented): there is NO Workflows binding yet. The
// route's selfTickLoop calls runOneTick until {continueRun:false} (or a safety
// cap); because every bit of state (cursor, counters, steering, drafts,
// briefs) is resumable from Postgres, a Workflows driver can wrap this same
// function later with zero schema change.
//
// The LLM is reached ONLY through the injected LlmCall built by makeLlmCall —
// tick tests stub global fetch; e2e uses scripts/mock-openrouter.ts, routed by
// the [[ctx:*]] prompt markers.

import type { AquillaDb } from "../../../../db/shim/postgres"
import { modelLanguageForLane } from "../../../../db/shared/lane-language"
import {
  getRun,
  failRun,
  confirmPause,
  parkRun,
  blockRunOnDecision,
  recordWaveOutcome,
  setSpanCursor,
  touchRun,
  readUnconsumedSteering,
  markSteeringConsumed,
  insertDrafts,
  findOccupiedCells,
  findProposedCellsFromOtherRuns,
  appendContextualRunEvent,
  type ContextualRun,
  type ContextualRunEvent,
  type ContextualParkReason,
  type ContextualRunStatus,
  type ContextualSpanReason,
  type SpanCursor,
  type StoredSpanSeed,
} from "../../../../db/shared/contextual-runs"
import {
  raiseDecisionOnce,
  findOpenDecisionForRun,
} from "../../../../db/shared/contextual-decisions"
import {
  proposeSceneBrief,
  listSceneBriefs,
  markStale,
  getSceneBrief,
} from "../../../../db/shared/scene-briefs"
import { getFileSegmentation } from "../../../../db/shared/file-segmentation"
import { selectCellPairs, type CellPair } from "../agent/tools/select-cells"
import { loadVirtualSourceFile, type ManifestR2Bucket } from "../../../../db/shared/virtual-source-store"
import { triageVerdicts, type TriageCall } from "./triage"
import { rulesForLane, type LintRule } from "../agent/lint"
import { loadProjectContext, type ProjectContext } from "./project-context"
import { openRouterExtras } from "../llm-vendor"
import type { PaidCallAdmit } from "../billing/agent-usage"
import { deriveSpanSeeds, seedsFromBoundaries } from "./segment"
import { lintSpanDraft } from "./lint-node"
import { runSpan, spanPairs, EXAMPLES_TARGET } from "./pipeline"
import { retrieveKnowledgeForDrafting } from "../../../../db/shared/knowledge"
import { styleInstructionsForCells } from "../../../../db/shared/style-instructions"
import { examplesForSpan } from "./bible-examples"
import type { NeighborBrief, LayerAboveBlock } from "./closure"
import { reflectAtPark } from "./reflect"
import { bibleReasonCode, prepareBibleWave, type BibleRun, type BibleTickDeps } from "./bible-run"
import { bibleGateOf, spanBible } from "./bible-span"
import { isBibleCode, recheckForStage, withBibleVerdicts } from "./bible-gates"
import { bibleFactsTraceRow, spanMetrics, spanMetricsTraceRow } from "./span-metrics"
import { raiseBibleFactQuestions } from "./bible-fact-questions"
import type { LlmCall, SpanSeed, SpanPhase, SpanReport, Tier } from "./types"
import { DEFAULT_LLM_MODEL_ID } from "../model-defaults"
import { ingestRunActivity } from "../team-ingest"
import { formatSpanRange } from "../../../../shared/span-label"
import {
  logVendorTimeout,
  vendorDeadline,
} from "../../../../shared/vendor-timeouts"

// ── Model + endpoint resolution ─────────────────────────────────────────────

export interface ContextualModels {
  fast: string
  mid: string
  deep: string
}

interface ModelEnv {
  /** Env fallbacks for the fast/deep tiers. The admin console's
   *  platform_settings values win over these — see resolveContextualModels.
   *  Kept because docs/COST-METERING.md drives offline costing runs through
   *  .dev.vars, which has no admin console. */
  CONTEXTUAL_FAST_MODEL?: string
  CONTEXTUAL_DEEP_MODEL?: string
  AGENT_DRAFT_MODEL_DEFAULT?: string
  AGENT_MODEL_DEFAULT?: string
}

/**
 * Tier → model map. Each tier resolves admin store → env var → default, the
 * same precedence the chat and agent models use: the admin console is the
 * primary control, and the env vars remain for surfaces that have no console
 * (offline costing runs through .dev.vars — docs/COST-METERING.md).
 *
 * mid follows the agent draft-model resolution; deep falls back to mid, so a
 * platform that configures only a fast model still behaves exactly as it did
 * before. Leaving fast unset is the status quo — every tier on one frontier
 * model — which is what makes the FAST setting the highest-leverage knob here.
 */
export function resolveContextualModels(
  env: ModelEnv,
  settings: {
    agentModel?: string
    agentDraftModel?: string
    contextualFastModel?: string
    contextualDeepModel?: string
  },
): ContextualModels {
  const agentModel = settings.agentModel || env.AGENT_MODEL_DEFAULT || DEFAULT_LLM_MODEL_ID
  const mid = settings.agentDraftModel || env.AGENT_DRAFT_MODEL_DEFAULT || agentModel
  return {
    fast: settings.contextualFastModel || env.CONTEXTUAL_FAST_MODEL || DEFAULT_LLM_MODEL_ID,
    mid,
    deep: settings.contextualDeepModel || env.CONTEXTUAL_DEEP_MODEL || mid,
  }
}

/** Same override rule as routes/agent.ts resolveOpenRouterUrl — dev/e2e point
 *  OPENROUTER_BASE_URL at scripts/mock-openrouter.ts; prod ignores it. */
export function resolveOpenRouterUrl(env: { OPENROUTER_BASE_URL?: string }): string {
  return env.OPENROUTER_BASE_URL
    ? `${env.OPENROUTER_BASE_URL.replace(/\/$/, "")}/chat/completions`
    : "https://openrouter.ai/api/v1/chat/completions"
}

/** One metered model call. `costCents` is 0 against any non-OpenRouter
 *  upstream (`usage.cost` is an OpenRouter extension — see lib/llm-vendor.ts),
 *  so the cost meter prices `promptTokens`/`completionTokens` offline instead
 *  of trusting this field. */
export interface LlmCallUsage {
  promptTokens: number
  completionTokens: number
  costCents: number
  /** Pipeline node that issued the call (LlmRequest.label); "" if unlabelled. */
  label: string
  /** Span the call belongs to (LlmRequest.spanId); "" outside a span. */
  spanId: string
  tier: Tier
  /** Model actually requested for this tier. */
  model: string
  latencyMs: number
  /** False when the call threw or returned no usage block — a failed call
   *  still costs wall-clock and still burdens the run's budget. */
  ok: boolean
  /** llama.cpp/llama-swap `timings.predicted_per_second`, when the upstream
   *  reports it. Absent for OpenRouter. */
  tokensPerSecond?: number
}

/** One model call's full content, for the step inspector's trace view. Fired
 *  once per call (after retries settle), success or failure. Unlike
 *  LlmCallUsage this carries the prompt and the reply, so it must only reach
 *  stores the project already trusts with that text (lib/contextual/traces.ts). */
export interface LlmCallTrace extends LlmCallUsage {
  system: string
  user: string
  /** The model's reply; null when the call failed. */
  output: string | null
  /** Machine error code ("provider_http_error status=429"); null on success.
   *  Never the provider's error body — see the note in makeLlmCall. */
  error: string | null
  /** OpenRouter generation id, for looking the call up on the provider side. */
  generationId?: string
  attempts: number
}

/** Bounded-concurrency gate. `limit <= 0` disables it entirely (no queueing,
 *  no bookkeeping) so the OpenRouter path behaves exactly as before. */
function makeGate(limit: number): <T>(fn: () => Promise<T>) => Promise<T> {
  if (limit <= 0) return (fn) => fn()
  let active = 0
  const waiting: (() => void)[] = []
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve))
    active++
    try {
      return await fn()
    } finally {
      active--
      waiting.shift()?.()
    }
  }
}

/** Build the pipeline's LlmCall over the OpenRouter chat-completions API
 *  (non-streaming). Throws on transport/HTTP errors — runSpan's nodes treat a
 *  throw as that call failing, and the tick records the span outcome.
 *
 *  `onUsage` fires exactly once per call, including on failure, so the cost
 *  meter counts attempts rather than successes: a model that fails a parse and
 *  forces a retry costs twice, and a ledger that only recorded successes would
 *  hide that. It must never throw — it is called from the LLM hot path. */
export function makeLlmCall(cfg: {
  url: string
  apiKey: string
  models: ContextualModels
  signal?: AbortSignal
  onUsage?: (u: LlmCallUsage) => void
  /** Same contract as onUsage (never throws, fires once per call), but with
   *  the prompt and reply attached. */
  onTrace?: (t: LlmCallTrace) => void
  /** Cap on HTTP requests in flight through THIS LlmCall at any moment.
   *  0/undefined = uncapped (the OpenRouter default). */
  maxInFlight?: number
  /** AQU-837 weekly-allowance admission: reserve before the request, settle
   *  the reported cost after. A refusal throws `usage_<reason>` before any
   *  attempt; a failed call holds its reservation for reconciliation. */
  admit?: PaidCallAdmit
}): LlmCall {
  // Span concurrency is not request concurrency: one span fans its verifier
  // panel out three-wide, so N spans burst to ~3N requests. Against an upstream
  // with a fixed slot count that burst is rejected outright, and retrying it
  // just re-collides. Gate here, where every node's call converges, so the
  // wave width stays a scheduling decision and this stays the hard limit.
  const gate = makeGate(cfg.maxInFlight ?? 0)
  return async (req) => {
    const model = cfg.models[req.tier as Tier]
    // Per-ATTEMPT, so a retry's recorded latency is its own round-trip and not
    // the backoff it waited through. Reset at the top of each attempt below.
    let startedAt = Date.now()
    const report = (
      u: Omit<LlmCallUsage, "label" | "spanId" | "tier" | "model" | "latencyMs">,
    ): void => {
      if (!cfg.onUsage) return
      try {
        cfg.onUsage({
          ...u,
          label: req.label ?? "",
          spanId: req.spanId ?? "",
          tier: req.tier as Tier,
          model,
          latencyMs: Date.now() - startedAt,
        })
      } catch {
        /* the meter must never break the run it is measuring */
      }
    }
    const failed = { promptTokens: 0, completionTokens: 0, costCents: 0, ok: false }
    let attempts = 0
    const trace = (
      u: Omit<LlmCallUsage, "label" | "spanId" | "tier" | "model" | "latencyMs">,
      result: { output: string | null; error: string | null; generationId?: string },
    ): void => {
      if (!cfg.onTrace) return
      try {
        cfg.onTrace({
          ...u,
          ...result,
          label: req.label ?? "",
          spanId: req.spanId ?? "",
          tier: req.tier as Tier,
          model,
          latencyMs: Date.now() - startedAt,
          system: req.system,
          user: req.user,
          attempts,
        })
      } catch {
        /* tracing must never break the run it is recording */
      }
    }

    // Capacity rejections are NOT model failures. A busy upstream (OpenRouter
    // rate limit, or a self-hosted server whose slots are all occupied) answers
    // in milliseconds with no tokens spent, but the pipeline treats a throw as
    // the node failing — and a rejected `ambiguity` verifier fails its whole
    // span. Wait for a slot instead. Each attempt is still metered, so
    // contention stays visible rather than being smoothed away.
    const requestBody = JSON.stringify({
      model,
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: req.user },
      ],
      max_tokens: req.maxTokens,
      temperature: req.temperature,
      ...openRouterExtras(cfg.url, "none"),
    })
    const RETRIABLE = new Set([429, 500, 502, 503, 504])
    const MAX_ATTEMPTS = 5

    interface UpstreamBody {
      id?: string
      choices?: { message?: { content?: string | null } }[]
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number }
      timings?: { predicted_per_second?: number }
    }
    type Attempt =
      | { ok: true; body: UpstreamBody }
      | { ok: false; status: number; code: "http_error" | "invalid_response" }

    let admission: Awaited<ReturnType<PaidCallAdmit>> | undefined
    if (cfg.admit) {
      admission = await cfg.admit({ model, promptChars: req.system.length + req.user.length, maxOutputTokens: req.maxTokens })
      if (!admission.ok) throw new Error(`usage_${admission.reason}`)
    }
    const hold = async () => { if (admission?.ok) await admission.hold(undefined) }
    let body!: UpstreamBody
    for (let attempt = 1; ; attempt++) {
      startedAt = Date.now()
      attempts = attempt
      let outcome: Attempt
      try {
        // The gate holds a slot only for the round-trip, never across the
        // backoff below — a sleeping retry must not occupy capacity.
        outcome = await gate<Attempt>(async () => {
          // AQU-1849: a deadline PER ATTEMPT (the retry backoff below is
          // outside it), linked to the run's signal when it has one. Without
          // it a hung provider held a gate slot indefinitely, starving the
          // other lanes behind the same gate.
          const deadline = vendorDeadline("openRouterNonStreaming", cfg.signal ?? null)
          let res: Response
          try {
            res = await fetch(cfg.url, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${cfg.apiKey}`,
                "Content-Type": "application/json",
              },
              body: requestBody,
              signal: deadline.signal,
            })
          } catch (err) {
            if (deadline.timedOut()) {
              // Reported as a retriable 504 so the backoff loop below gets its
              // normal attempts and then fails as provider_http_error
              // status=504 — a hang is now indistinguishable, to the caller,
              // from the gateway timeout it really is.
              logVendorTimeout("openRouterNonStreaming", err)
              return { ok: false, status: 504, code: "http_error" }
            }
            throw err
          } finally {
            deadline.clear()
          }
          if (!res.ok) {
            // Provider bodies are untrusted and may echo credentials, prompts,
            // or user text. Never materialize them in an Error that can reach
            // the durable run row or a live progress frame.
            try {
              await res.body?.cancel()
            } catch {
              /* cancellation is cleanup only */
            }
            return { ok: false, status: res.status, code: "http_error" }
          }
          try {
            return { ok: true, body: (await res.json()) as UpstreamBody }
          } catch {
            return { ok: false, status: res.status, code: "invalid_response" }
          }
        })
      } catch {
        report(failed)
        const code = cfg.signal?.aborted ? "provider_request_aborted" : "provider_transport_error"
        trace(failed, { output: null, error: code })
        await hold()
        throw new Error(code)
      }
      if (outcome.ok) {
        body = outcome.body
        break
      }

      report(failed)
      if (
        outcome.code === "invalid_response"
        || !RETRIABLE.has(outcome.status)
        || attempt >= MAX_ATTEMPTS
        || cfg.signal?.aborted
      ) {
        const code = outcome.code === "invalid_response"
          ? "provider_invalid_response"
          : "provider_http_error"
        trace(failed, { output: null, error: `${code} status=${outcome.status}` })
        await hold()
        throw new Error(`${code} status=${outcome.status}`)
      }
      // Exponential backoff with jitter — without the jitter every rejected
      // lane in a wave would wake at the same instant and collide again.
      const backoffMs = Math.min(1000 * 2 ** (attempt - 1), 8000) * (0.5 + Math.random())
      await new Promise((r) => setTimeout(r, backoffMs))
    }
    if (admission?.ok) await admission.settle({ id: body.id, usage: body.usage })
    const tps = body.timings?.predicted_per_second
    const usage = {
      promptTokens: body.usage?.prompt_tokens ?? 0,
      completionTokens: body.usage?.completion_tokens ?? 0,
      costCents: (body.usage?.cost ?? 0) * 100,
      ok: body.usage !== undefined,
      ...(typeof tps === "number" ? { tokensPerSecond: tps } : {}),
    }
    report(usage)
    const output = body.choices?.[0]?.message?.content ?? ""
    trace(usage, { output, error: null, ...(body.id ? { generationId: body.id } : {}) })
    return output
  }
}

// ── Progress frames (shapes mirror src/lib/contextual/run-store.ts) ─────────

export interface ContextualRunStateFrame {
  type: "contextual.run.state"
  runId: string
  fileId: string
  targetLang: string
  status: ContextualRunStatus
  done: number
  total: number
  failed?: number
  /** Why a `parked` run stopped (AQU-1300). Carried on the LIVE frame, not
   *  left to the next poll: parking is the moment the UI has to switch from
   *  "drafting" to "waiting for you", and a frame that says only `parked`
   *  cannot tell that apart from "finished". Omitted on every other status. */
  parkReason?: ContextualParkReason
}

export interface ContextualSceneFrame {
  type: "contextual.scene"
  runId: string
  sceneBriefId: string
  spanLabel: string
  ambiguityCount: number
  /** Which lane this belongs to (a wave runs several spans at once). */
  spanId?: string
}

export interface ContextualSpanFrame {
  type: "contextual.span"
  runId: string
  spanLabel: string
  staged: number
  skipped: number
  verdictSummary: string
  spanId?: string
  /** Sanitized durable outcome fields. `verdictSummary` remains a live-display
   * string; persistence records only this categorical subset. */
  outcome?: "complete" | "partial" | "failed"
  reasons?: ContextualSpanReason[]
  calls?: number
  units?: number
}

/** A lane OPENS. Emitted before any model call, so the UI never shows dead air
 *  while the closure loop reads context (the slowest phase of a span). */
export interface ContextualSpanStartFrame {
  type: "contextual.span.start"
  runId: string
  fileId: string
  targetLang: string
  spanId: string
  spanLabel: string
}

/** Within-lane phase movement — decoration only, never a control signal. */
export interface ContextualPhaseFrame {
  type: "contextual.phase"
  runId: string
  spanId: string
  spanLabel: string
  phase: SpanPhase
}

/** THE payload the user is waiting for: text that just cleared verification
 *  and landed as a reviewable draft. Batched per span (a wave stages tens of
 *  cells at once) and capped — the client refetches the tail from
 *  GET …/contextual/drafts when `truncated` is set. */
export interface ContextualDraftsFrame {
  type: "contextual.drafts"
  runId: string
  fileId: string
  /** Empty string is Project default. Consumers fail closed when this does
   *  not match the editor's attached language lane. */
  targetLang: string
  spanId?: string
  spanLabel: string
  /** Authoritative staged count when the draft payload below is capped. */
  draftCount?: number
  drafts: { draftId: string; cellId: string; text: string }[]
  truncated?: boolean
}

/** A park's reflection staged memory proposals for review (AQU-1302). ONE
 *  frame per reflection, carrying only the count — the notes themselves are
 *  reviewable rows in the Memory tab, and `failed` marks a reflection whose
 *  model call did not come back, so a run that quietly stopped learning is
 *  visible in its own activity rather than only in worker logs. */
export interface ContextualMemoriesFrame {
  type: "contextual.memories"
  runId: string
  count: number
  failed?: boolean
}

export type ContextualProgressFrame =
  | ContextualRunStateFrame
  | ContextualSceneFrame
  | ContextualSpanFrame
  | ContextualSpanStartFrame
  | ContextualPhaseFrame
  | ContextualDraftsFrame
  | ContextualMemoriesFrame

/** Frame-size guards: a draft burst must not turn one span into a megabyte of
 *  WebSocket traffic. Beyond these the client refetches the authoritative list. */
export const MAX_DRAFTS_PER_FRAME = 40
export const MAX_DRAFT_TEXT_CHARS = 2000

export function runStateFrame(run: ContextualRun): ContextualRunStateFrame {
  return {
    type: "contextual.run.state",
    runId: run.id,
    fileId: run.fileId,
    targetLang: run.targetLang,
    status: run.status,
    done: run.doneSpans,
    total: run.totalSpans,
    failed: run.failedSpans,
    ...(run.status === "parked" && run.parkReason ? { parkReason: run.parkReason } : {}),
  }
}

/** Persist one live progress frame as a bounded product-activity fact. The
 * draft frame intentionally loses draft ids/text here: only count + cell ids
 * cross the durable telemetry boundary.
 *
 * This is the single server-side path that records narrative activity, so it
 * is also where the shared team channel is fed (lib/team-ingest.ts). The
 * write-through is best-effort by construction — `ingestRunActivity` never
 * throws — so a channel outage cannot stop a run. */
export async function persistContextualProgressFrame(
  db: AquillaDb,
  scope: { projectId: string; fileId: string },
  frame: ContextualProgressFrame,
): Promise<void> {
  const event = await appendProgressFrameEvent(db, scope, frame)
  if (event) await ingestRunActivity(db, event)
}

/** Every frame kind maps to exactly one durable event today. The `undefined`
 *  tail is for a frame kind added later and not yet mapped: it records
 *  nothing and feeds nothing, rather than half-writing. */
async function appendProgressFrameEvent(
  db: AquillaDb,
  scope: { projectId: string; fileId: string },
  frame: ContextualProgressFrame,
): Promise<ContextualRunEvent | undefined> {
  switch (frame.type) {
    case "contextual.run.state":
      return appendContextualRunEvent(db, {
        runId: frame.runId,
        projectId: scope.projectId,
        fileId: scope.fileId,
        kind: "run_state",
        status: frame.status,
        details: { done: frame.done, total: frame.total, failed: frame.failed ?? 0 },
      })
    case "contextual.span.start":
      return appendContextualRunEvent(db, {
        runId: frame.runId,
        projectId: scope.projectId,
        fileId: scope.fileId,
        kind: "span_started",
        spanId: frame.spanId,
        spanLabel: frame.spanLabel,
        status: "started",
      })
    case "contextual.phase":
      return appendContextualRunEvent(db, {
        runId: frame.runId,
        projectId: scope.projectId,
        fileId: scope.fileId,
        kind: "phase",
        spanId: frame.spanId,
        spanLabel: frame.spanLabel,
        phase: frame.phase,
      })
    case "contextual.scene":
      return appendContextualRunEvent(db, {
        runId: frame.runId,
        projectId: scope.projectId,
        fileId: scope.fileId,
        kind: "scene_ready",
        spanId: frame.spanId,
        spanLabel: frame.spanLabel,
        status: "complete",
        details: {
          sceneBriefId: frame.sceneBriefId,
          ambiguityCount: frame.ambiguityCount,
        },
      })
    case "contextual.drafts":
      return appendContextualRunEvent(db, {
        runId: frame.runId,
        projectId: scope.projectId,
        fileId: scope.fileId,
        kind: "drafts_staged",
        spanId: frame.spanId,
        spanLabel: frame.spanLabel,
        status: "complete",
        details: {
          count: frame.draftCount ?? frame.drafts.length,
          cellIds: frame.drafts.map((draft) => draft.cellId),
          truncated: frame.truncated === true,
        },
      })
    case "contextual.memories":
      return appendContextualRunEvent(db, {
        runId: frame.runId,
        projectId: scope.projectId,
        fileId: scope.fileId,
        kind: "memories_proposed",
        status: frame.failed === true ? "failed" : "complete",
        details: { count: frame.count },
      })
    case "contextual.span":
      return appendContextualRunEvent(db, {
        runId: frame.runId,
        projectId: scope.projectId,
        fileId: scope.fileId,
        kind: "span_outcome",
        spanId: frame.spanId,
        spanLabel: frame.spanLabel,
        status: frame.outcome ?? "complete",
        details: {
          staged: frame.staged,
          skipped: frame.skipped,
          reasons: frame.reasons,
          calls: frame.calls,
          units: frame.units,
        },
      })
  }
}

// ── Wave sizing + ordering ──────────────────────────────────────────────────

/** Ceiling on spans a single run drives concurrently. */
export const MAX_WAVE_CONCURRENCY = 6
/** Below this many remaining spans a run stays serial: a graph pays scheduling
 *  and burst-rate overhead a chain does not, and on small files that overhead
 *  is the whole cost. Wide work is where fan-out pays. */
const SPANS_PER_LANE = 8

/** How many spans to run at once, given how much work is left. */
export function waveSize(spansRemaining: number, cap: number = MAX_WAVE_CONCURRENCY): number {
  if (spansRemaining <= 1) return 1
  const ceiling = Math.max(1, Math.min(cap, MAX_WAVE_CONCURRENCY))
  return Math.max(1, Math.min(ceiling, Math.ceil(spansRemaining / SPANS_PER_LANE)))
}

/**
 * Rotate the seed list so the span covering `anchorCellId` runs FIRST, with
 * document order preserved from there and wrapping to the top.
 *
 * Coverage is identical — every seed still runs exactly once — but the first
 * results land where the user is already looking instead of at the top of a
 * file they may be nowhere near. Perceived latency is the product metric here;
 * total latency is unchanged.
 */
export function orderSeedsFromAnchor(
  seeds: StoredSpanSeed[],
  anchorCellId: string | null | undefined,
  pairs: CellPair[],
): StoredSpanSeed[] {
  if (!anchorCellId || seeds.length < 2) return seeds
  const order = new Map(pairs.map((p, i) => [p.cellId, i]))
  const anchorPos = order.get(anchorCellId)
  if (anchorPos === undefined) return seeds
  const hit = seeds.findIndex((s) => {
    const start = order.get(s.startCellId)
    const end = order.get(s.endCellId)
    return start !== undefined && end !== undefined && anchorPos >= start && anchorPos <= end
  })
  if (hit <= 0) return seeds
  return [...seeds.slice(hit), ...seeds.slice(0, hit)]
}

// ── Span label ("LUK 1:1–1:8") — display only, never authoritative ──────────

export function spanLabel(seed: Pick<StoredSpanSeed, "startCellId" | "endCellId">, pairs: CellPair[]): string {
  const startIdx = pairs.findIndex((pair) => pair.cellId === seed.startCellId)
  const endIdx = pairs.findIndex((pair) => pair.cellId === seed.endCellId)
  return formatSpanRange(
    startIdx >= 0 ? { canonicalRef: pairs[startIdx]?.canonicalRef, ordinal: startIdx + 1 } : null,
    endIdx >= 0 ? { canonicalRef: pairs[endIdx]?.canonicalRef, ordinal: endIdx + 1 } : null,
  ) ?? ""
}

// ── Context assembly ────────────────────────────────────────────────────────
//
// Project context now comes from lib/contextual/project-context.ts, which
// reads the whole settings blob rather than just the brief's L1 summary. That
// is where the project's TERMINOLOGY lives — key-term decisions that used to
// be compiled to rules client-side only, so no server-side draft or lint ever
// saw them.

/** Approved briefs adjacent to the seed, sided by document position. */
async function loadNeighborBriefs(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  laneId: string,
  seed: StoredSpanSeed,
  pairs: CellPair[],
): Promise<NeighborBrief[]> {
  try {
    const approved = await listSceneBriefs(db, projectId, {
      fileId,
      status: "approved",
      laneId,
    })
    const order = new Map(pairs.map((p, i) => [p.cellId, i]))
    const seedStart = order.get(seed.startCellId) ?? 0
    const out: NeighborBrief[] = []
    for (const b of approved) {
      const pos = order.get(b.startCellId)
      if (pos === undefined || !b.l1Summary) continue
      // Skip a brief covering the seed's own span (re-work path).
      if (b.startCellId === seed.startCellId && b.endCellId === seed.endCellId) continue
      out.push({ id: b.id, l1Summary: b.l1Summary, side: pos < seedStart ? "before" : "after" })
    }
    return out
  } catch {
    return []
  }
}

/**
 * Cell ids the importer flagged as paragraph starts.
 *
 * Parsers record `paragraphStart` on the first cell of every prose paragraph
 * (docx.ts, markdown.ts, the Paratext path), `src/lib/import.ts` folds it into
 * the create event's metadata, and the projection lands it in
 * `cells.metadata`. Nothing server-side read it until now, so `deriveSpanSeeds`
 * was called with no options and its paragraph branch was unreachable: every
 * non-Scripture discourse file — docx, epub, markdown, subtitles — was cut
 * into fixed 10-cell chunks that ignore where the prose actually breaks.
 *
 * Degrades to [] on any error. Segmentation is a heuristic; failing to read a
 * heuristic's input must never fail the run that depends on it.
 */
async function loadParagraphStarts(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  r2?: ManifestR2Bucket,
): Promise<string[]> {
  try {
    // AQU-2459: asked first, because a virtual file has rows for its edited
    // lines only.
    if (r2) {
      const vFile = await loadVirtualSourceFile(db, r2, projectId, fileId)
      if (vFile) {
        return vFile.rows
          .filter((r) => r.tombstoned_at == null && r.metadata?.paragraphStart === true)
          .map((r) => r.cell_id)
      }
    }
    const { results } = await db
      .prepare(
        // AQU-1610: a source row is `side = 'source'`, whatever lane it is in.
        `SELECT cell_id FROM cells
          WHERE project_id = ? AND file_id = ? AND side = 'source'
            AND metadata ->> 'paragraphStart' = 'true'`,
      )
      .bind(projectId, fileId)
      .all<{ cell_id: string }>()
    return (results ?? []).map((r) => r.cell_id)
  } catch (err) {
    console.error("[contextual] failed to read paragraph starts (falling back):", err)
    return []
  }
}

/**
 * Settle this run's span boundaries.
 *
 * Precedence, most-specific first:
 *   1. an EXPLICIT stored boundary list — a person or a re-segmentation pass
 *      said where the spans go, and that outranks anything derived;
 *   2. a FIXED size a person chose for this file;
 *   3. structure derived from the file itself (canonical refs → paragraph
 *      marks → fixed chunks).
 *
 * Every stored strategy degrades to (3) rather than failing: a boundary list
 * whose endpoints no longer resolve, an unreadable row, a file that changed
 * shape underneath a saved segmentation. A run with imperfect boundaries still
 * translates the file; a run with no boundaries translates nothing.
 */
/** Dry-run a stored-strategy override for the segmentation preview. Does not
 *  write. Auto/fixed only — explicit is the AI list, which has to be generated. */
export type SegmentationPreviewQuery = {
  strategy: "auto" | "fixed"
  fixedSize?: number
}

async function deriveAutoSeeds(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  pairs: CellPair[],
  r2?: ManifestR2Bucket,
): Promise<SpanSeed[]> {
  const paragraphStartCellIds = await loadParagraphStarts(db, projectId, fileId, r2)
  return deriveSpanSeeds(
    fileId,
    pairs,
    paragraphStartCellIds.length > 0 ? { paragraphStartCellIds } : undefined,
  )
}

export async function resolveSpanSeeds(
  db: AquillaDb,
  projectId: string,
  fileId: string,
  pairs: CellPair[],
  preview?: SegmentationPreviewQuery,
  r2?: ManifestR2Bucket,
): Promise<SpanSeed[]> {
  if (preview?.strategy === "fixed") {
    return deriveSpanSeeds(fileId, pairs, { fixedSize: preview.fixedSize })
  }
  if (preview?.strategy === "auto") {
    return deriveAutoSeeds(db, projectId, fileId, pairs, r2)
  }

  let stored: Awaited<ReturnType<typeof getFileSegmentation>> = null
  try {
    stored = await getFileSegmentation(db, projectId, fileId)
  } catch (err) {
    console.error("[contextual] failed to read stored segmentation (deriving instead):", err)
  }

  if (stored?.strategy === "explicit" && stored.boundaries && stored.boundaries.length > 0) {
    const seeds = seedsFromBoundaries(fileId, pairs, stored.boundaries)
    if (seeds) return seeds
    console.error(
      `[contextual] stored boundaries for ${fileId} no longer match the file — deriving instead`,
    )
  }
  if (stored?.strategy === "fixed" && stored.fixedSize) {
    return deriveSpanSeeds(fileId, pairs, { fixedSize: stored.fixedSize })
  }

  return deriveAutoSeeds(db, projectId, fileId, pairs, r2)
}

// ── Steering ────────────────────────────────────────────────────────────────

interface SteeringOutcome {
  directions: string[]
  /** Entry ids of the directions above — consumed by the caller ONLY when a
   *  span actually runs. A direction sent to an exhausted run must stay
   *  queued (visible as a chip) until there is a span for it to shape;
   *  consuming it on a park-only wake would swallow it with zero effect. */
  directionIds: string[]
  /** Seeds re-enqueued by refresh_span (appended to the cursor). */
  refreshedSeeds: StoredSpanSeed[]
}

/** Read the run's unconsumed steering. refresh_span entries (body =
 *  sceneBriefId) mark the brief stale, re-enqueue the matching span, and are
 *  consumed here along with notes (recorded-for-humans only). Directions are
 *  returned UNCONSUMED — the tick consumes them only when a span runs. */
async function consumeSteering(
  db: AquillaDb,
  run: ContextualRun,
  cursor: SpanCursor | null,
): Promise<SteeringOutcome> {
  const entries = await readUnconsumedSteering(db, {
    projectId: run.projectId,
    fileId: run.fileId,
    runId: run.id,
  })
  const directions: string[] = []
  const directionIds: string[] = []
  const consumedNow: string[] = []
  const refreshedSeeds: StoredSpanSeed[] = []
  for (const e of entries) {
    if (e.kind === "direction") {
      directions.push(e.body)
      directionIds.push(e.id)
    } else if (e.kind === "refresh_span") {
      const briefId = e.body.trim()
      const brief = await getSceneBrief(db, briefId)
      if (
        brief &&
        brief.projectId === run.projectId &&
        brief.fileId === run.fileId &&
        brief.laneId === run.laneId
      ) {
        await markStale(db, briefId, "steering-refresh")
        const seed = cursor?.seeds.find(
          (s) => s.startCellId === brief.startCellId && s.endCellId === brief.endCellId,
        )
        if (seed) refreshedSeeds.push(seed)
      }
      consumedNow.push(e.id)
    } else {
      // kind === "note": consumed without pipeline effect (a message to humans).
      consumedNow.push(e.id)
    }
  }
  if (consumedNow.length > 0) await markSteeringConsumed(db, consumedNow)
  return { directions, directionIds, refreshedSeeds }
}

// ── The tick ────────────────────────────────────────────────────────────────

export interface TickDeps {
  db: AquillaDb
  runId: string
  llm: LlmCall
  /** Best-effort progress notification (sync-worker DO fan-out). */
  notify?: (frame: ContextualProgressFrame) => Promise<void>
  signal?: AbortSignal
  /** Spans to drive concurrently this wave. Defaults to `waveSize()` over the
   *  remaining spans; pass 1 to force the original strictly-serial behaviour. */
  concurrency?: number
  /** Per-cell QA triage at staging (triage.ts). Omitted → fixed rules. */
  triage?: TriageCall
  /** AQU-1690: Bible data switches and the pack loader. Omitted → no Bible data. */
  bible?: BibleTickDeps
  /** AQU-2459 Phase B: R2 bucket for hydrating virtual source cells. */
  r2?: ManifestR2Bucket
}

export interface TickResult {
  continueRun: boolean
  status: string
  /** The wave's LAST span report — kept singular for callers written against
   *  the one-span-per-tick contract. `reports` carries the whole wave. */
  report?: SpanReport
  reports?: SpanReport[]
}

/** Shared per-run context, loaded ONCE per wave rather than once per span. */
interface RunContext {
  ctx: ProjectContext
  rules: LintRule[]
  pairs: CellPair[]
  layerAbove: LayerAboveBlock[]
  excludedCellIds: Set<string>
  /** AQU-1690: the wave's Bible data, or why there is none. */
  bible: BibleRun
  scope: {
    projectId: string
    fileId: string
    targetLang: string
    orderedCellIds: string[]
    untranslatedCellIds: string[]
    fileKind: string
  }
}

interface SpanOutcome {
  outcome: "done" | "failed" | "blocked"
  lastError: string | null
  report?: SpanReport
}

/** Reduce pipeline/model prose to a stable categorical vocabulary before it
 * reaches durable activity. This preserves the reason a user can act on
 * without persisting verifier reasoning or upstream response text. */
function spanReasonCodes(
  report: SpanReport | undefined,
  outcome: "done" | "failed" | "blocked",
  occupiedAtStage: number,
  bible: BibleRun,
): ContextualSpanReason[] {
  const reasons = new Set<ContextualSpanReason>()
  if (outcome === "failed") reasons.add("span_failed")
  if (occupiedAtStage > 0) reasons.add("target_already_filled")
  const bibleReason = bibleReasonCode(bible)
  if (bibleReason) reasons.add(bibleReason)
  for (const reason of report?.incompleteReasons ?? []) {
    if (reason.startsWith("scene construal did not close")) reasons.add("scene_construal_incomplete")
    else if (reason.startsWith("draft attempt")) reasons.add("draft_failed")
    else if (reason.startsWith("verifier barrier unmet")) reasons.add("verification_unavailable")
  }
  for (const skipped of report?.cellsSkipped ?? []) {
    if (skipped.reason.startsWith("construal incomplete")) reasons.add("scene_construal_incomplete")
    else if (skipped.reason.startsWith("draft failed")) reasons.add("draft_failed")
    else if (skipped.reason.startsWith("no draft returned")) reasons.add("no_draft_returned")
    else if (skipped.reason.startsWith("verification unavailable")) reasons.add("verification_unavailable")
    else if (skipped.reason.startsWith("rejected by quorum twice")) reasons.add("rejected_by_quorum")
  }
  return [...reasons]
}

/**
 * Drive ONE span end to end, emitting live frames as it goes. Pure with
 * respect to the run row — the caller records every outcome in one guarded
 * write, so a wave's spans never race each other on the counters.
 */
async function processSpan(
  deps: TickDeps,
  run: ContextualRun,
  shared: RunContext,
  storedSeed: StoredSpanSeed,
  steeringDirections: string[],
  notify: (frame: ContextualProgressFrame) => Promise<void>,
): Promise<SpanOutcome> {
  const { db } = deps
  const seed: SpanSeed = {
    id: storedSeed.id,
    fileId: storedSeed.fileId,
    anchorCellId: storedSeed.anchorCellId,
    startCellId: storedSeed.startCellId,
    endCellId: storedSeed.endCellId,
    seedSource: storedSeed.seedSource as SpanSeed["seedSource"],
  }
  const label = spanLabel(storedSeed, shared.pairs)
  const bibleGate = bibleGateOf(shared.bible)

  // The lane opens BEFORE the closure loop's first model call — otherwise the
  // UI shows nothing at all through the slowest phase of the span.
  await notify({
    type: "contextual.span.start",
    runId: run.id,
    fileId: run.fileId,
    targetLang: run.targetLang,
    spanId: seed.id,
    spanLabel: label,
  })

  const neighborBriefs = await loadNeighborBriefs(
    db,
    run.projectId,
    run.fileId,
    run.laneId,
    storedSeed,
    shared.pairs,
  )

  let outcome: "done" | "failed" | "blocked" = "done"
  let lastError: string | null = null
  let report: SpanReport | undefined
  let occupiedAtStage = 0
  let phaseActivity = Promise.resolve()
  const targetLanguage = await modelLanguageForLane(
    db,
    run.projectId,
    { laneId: run.laneId, tag: run.targetLang },
    shared.ctx.targetLanguage,
  )
  // AQU-2342: the style rules in force for this span, resolved as the editor
  // resolves them (db/shared/style-instructions.ts).
  const styleInstructions = await styleInstructionsForCells(db, {
    projectId: run.projectId,
    fileId: run.fileId,
    cells: spanPairs(seed, shared.pairs),
    settings: { fileGenres: shared.ctx.fileGenres },
  })
  const knowledge = await retrieveKnowledgeForDrafting(
    db,
    run.projectId,
    spanPairs(seed, shared.pairs).map((p) => p.source),
  )
  // AQU-1690: the facts this span's prompts carry, and (below) its metrics.
  const factsRow = bibleFactsTraceRow(seed.id, spanPairs(seed, shared.pairs), shared.bible)
  if (factsRow) deps.bible?.trace?.(factsRow)
  const residual: Record<string, number> = {}
  try {
    report = await runSpan({
      seed,
      scope: shared.scope,
      pairs: shared.pairs,
      excludedCellIds: shared.excludedCellIds,
      neighborBriefs,
      layerAbove: shared.layerAbove,
      // AQU-1690: validated pairs like this span first (speaker, quote shape,
      // participants); without Bible data, the first ones in file order.
      examples: examplesForSpan(
        shared.pairs,
        spanPairs(seed, shared.pairs),
        EXAMPLES_TARGET,
        shared.bible.state === "ready" ? shared.bible.data.facts : undefined,
      ),
      // AQU-2342: the one instructions text; the concepts get scoped to this
      // span's source text inside runSpan.
      ...(shared.ctx.translationInstructions ? { translationInstructions: shared.ctx.translationInstructions } : {}),
      ...(shared.ctx.concepts.length > 0 ? { concepts: shared.ctx.concepts } : {}),
      // AQU-2342: the Language profile rides in the checks hint; the decision
      // log reaches the performer through the instructions.
      languageProfile: shared.ctx.languageProfile,
      ...(styleInstructions.length > 0 ? { styleInstructions } : {}),
      ...(knowledge.length > 0 ? { knowledge } : {}),
      ...(shared.ctx.termMatching ? { termMatching: shared.ctx.termMatching } : {}),
      ...(shared.bible.state === "ready"
        ? {
            bible: spanBible(shared.bible.data, {
              pairs: shared.pairs,
              spanId: seed.id,
              ...(deps.bible?.judge ? { judge: deps.bible.judge } : {}),
            }),
          }
        : {}),
      ...(steeringDirections.length > 0 ? { steeringDirections } : {}),
      rules: shared.rules,
      ...(shared.ctx.sourceLanguage ? { sourceLanguage: shared.ctx.sourceLanguage } : {}),
      ...(targetLanguage ? { targetLanguage } : {}),
      // Tag every call this span makes, for cost attribution. A wave runs
      // several spans concurrently, so the span id must ride the request
      // rather than live in shared mutable state.
      llm: (req) => deps.llm({ ...req, spanId: seed.id }),
      onPhase: (phase: SpanPhase) => {
        // RunSpan's phase callback is synchronous, so serialize the async
        // durable writes here and drain them before the span outcome. Failure
        // remains decorative (never breaks translation work), matching the
        // callback's existing contract.
        phaseActivity = phaseActivity
          .then(() =>
            notify({
              type: "contextual.phase",
              runId: run.id,
              spanId: seed.id,
              spanLabel: label,
              phase,
            }),
          )
          .catch(() => {})
      },
      persistBrief: async (brief) => {
        const proposed = await proposeSceneBrief(db, {
          projectId: run.projectId,
          fileId: run.fileId,
          startCellId: brief.startCellId,
          endCellId: brief.endCellId,
          laneId: run.laneId,
          construal: brief.l2Construal,
          ambiguityRegister: brief.ambiguityRegister,
          l1Summary: brief.l1Summary,
          provenance: {
            runId: run.id,
            spanSeedSource: seed.seedSource,
            closureRounds: brief.provenance.closureRounds,
            windowCellIds: brief.provenance.windowCellIds,
          },
          createdBy: run.initiatedBy,
        })
        if (proposed.status !== "ok") {
          throw new Error(`scene brief rejected: ${proposed.message}`)
        }
        await notify({
          type: "contextual.scene",
          runId: run.id,
          sceneBriefId: proposed.brief.id,
          spanLabel: label,
          ambiguityCount: brief.ambiguityRegister.length,
          spanId: seed.id,
        })
        return proposed.brief.id
      },
      lint: async (draft) =>
        lintSpanDraft(shared.rules, shared.pairs, draft, shared.ctx.concepts, shared.ctx.termMatching, bibleGate ?? undefined),
      stage: async (draft) => {
        // Anti-clobber, checked as late as possible: a human may have typed
        // into one of these cells while the span was running. `pairs` is a
        // snapshot from wave start, so re-read the live targets and drop any
        // cell that gained one. Drafts are proposals, never commits — but a
        // proposal over someone's fresh work is still noise they must dismiss.
        const occupied = await findOccupiedCells(db, {
          projectId: run.projectId,
          fileId: run.fileId,
          cellIds: draft.cells.map((c) => c.cellId),
          laneId: run.laneId,
        })
        occupiedAtStage += occupied.size
        const fresh = draft.cells.filter((c) => !occupied.has(c.cellId))
        if (fresh.length === 0) {
          return { proposalId: "", spanId: draft.spanId, stagedCellIds: [], verdicts: {} }
        }
        // AQU-1690: re-check the Bible data expectations on the FINAL text, so
        // every bkp: code describes the staged words. A warning that survived
        // its repair stages the cell for a person, never skips it.
        const rechecks = new Map(
          fresh.map((c) => [c.cellId, bibleGate ? recheckForStage(bibleGate, c.cellId, c.text, c.findings ?? []) : null]),
        )
        for (const recheck of rechecks.values()) {
          for (const code of recheck?.findings ?? []) if (isBibleCode(code)) residual[code] = (residual[code] ?? 0) + 1
        }
        // Finding codes + a "needs a human?" call per flagged cell, stored on
        // the draft for the PR view. Never blocks staging (triage.ts).
        const pairById = new Map(shared.pairs.map((p) => [p.cellId, p]))
        const verdictsByCell = await triageVerdicts(
          fresh.map((c) => ({
            cellId: c.cellId,
            ref: pairById.get(c.cellId)?.canonicalRef ?? null,
            source: pairById.get(c.cellId)?.source ?? "",
            text: c.text,
            findings: rechecks.get(c.cellId)?.findings ?? c.findings ?? [],
          })),
          deps.triage ?? (async (input) => ({ answers: input.fallback(), decidedBy: "heuristic", model: null, usage: null })),
        )
        const staged = await insertDrafts(db, {
          runId: run.id,
          projectId: run.projectId,
          fileId: run.fileId,
          sceneBriefId: draft.sceneBriefId,
          drafts: fresh.map((c) => ({
            cellId: c.cellId,
            text: c.text,
            // AQU-1701: a finding's own evidence (bkp:C1) replaces its "flag".
            verdicts: withBibleVerdicts({ ...verdictsByCell.get(c.cellId), ...c.values }, rechecks.get(c.cellId) ?? null),
            provenance: {
              spanId: draft.spanId,
              spanLabel: label,
              promptVersion: draft.promptVersion,
              exampleIds: draft.exampleIds,
            },
          })),
        })
        // The moment that makes the feature legible: verified text, streamed
        // to every open editor on this project.
        if (staged.length > 0) {
          // Live frames are an optimization, never the authoritative review
          // payload. Do not send a cropped suggestion that the editor could
          // mistake for the full text stored in Postgres. Omit oversized
          // entries and mark the frame incomplete so the client refetches the
          // exact draft before exposing any review action.
          const frameDrafts = staged
            .slice(0, MAX_DRAFTS_PER_FRAME)
            .filter((draft) => draft.text.length <= MAX_DRAFT_TEXT_CHARS)
            .map((draft) => ({
              draftId: draft.id,
              cellId: draft.cellId,
              text: draft.text,
            }))
          const frameIsTruncated =
            staged.length > MAX_DRAFTS_PER_FRAME ||
            frameDrafts.length !== Math.min(staged.length, MAX_DRAFTS_PER_FRAME)
          await notify({
            type: "contextual.drafts",
            runId: run.id,
            fileId: run.fileId,
            targetLang: run.targetLang,
            spanId: seed.id,
            spanLabel: label,
            draftCount: staged.length,
            drafts: frameDrafts,
            ...(frameIsTruncated ? { truncated: true } : {}),
          })
        }
        return {
          proposalId: staged[0]?.id ?? crypto.randomUUID(),
          spanId: draft.spanId,
          stagedCellIds: staged.map((d) => d.cellId),
          verdicts: {},
        }
      },
    })
    await phaseActivity
    const skippedCount = report.cellsSkipped.length
    if (report.decisionRequired) {
      outcome = "blocked"
    } else if (skippedCount > 0) {
      // A named skip is unfinished work even when sibling cells staged cleanly.
      // Keep the useful partial proposals, but account the passage in the
      // failure counter so the overview cannot call it a clean completion.
      outcome = "failed"
      lastError = report.cellsStaged.length > 0
        ? "Some cells could not be drafted and need attention."
        : "This passage could not produce a reviewable draft."
    } else if (report.incomplete && report.cellsStaged.length === 0) {
      outcome = "failed"
      lastError = report.incompleteReasons.join("; ").slice(0, 2000) || "span incomplete"
    }
  } catch (err) {
    await phaseActivity
    outcome = "failed"
    lastError = (err instanceof Error ? err.message : String(err)).slice(0, 2000)
  }

  const skippedCount = report?.cellsSkipped.length ?? 0
  const stagedCount = report?.cellsStaged.length ?? 0
  // Event outcome describes the evidence produced; aggregate outcome above
  // describes whether the passage needs attention. A partially staged span
  // with named skips is therefore `partial` evidence but one failed passage.
  const eventOutcome = skippedCount > 0
    ? stagedCount > 0 ? "partial" : "failed"
    : outcome === "failed"
      ? "failed"
      : report?.incomplete || occupiedAtStage > 0
        ? "partial"
        : "complete"
  const reasons = spanReasonCodes(report, outcome, occupiedAtStage, shared.bible)
  deps.bible?.trace?.(spanMetricsTraceRow(spanMetrics(seed.id, report, shared.bible, residual)))
  await notify({
    type: "contextual.span",
    runId: run.id,
    spanLabel: label,
    staged: stagedCount,
    skipped: skippedCount + occupiedAtStage,
    // Only stable categories cross the activity boundary. Verifier/model
    // prose remains inside the transient report and is never persisted.
    verdictSummary: eventOutcome === "complete"
      ? "complete"
      : `${eventOutcome}: ${reasons.join(", ") || "attention_required"}`,
    spanId: seed.id,
    outcome: eventOutcome,
    ...(reasons.length > 0 ? { reasons } : {}),
    ...(report ? { calls: report.callsUsed, units: report.unitsUsed } : {}),
  })

  return { outcome, lastError, ...(report ? { report } : {}) }
}

/**
 * Reflect once on a run that just parked, and record the result on the run's
 * own activity (AQU-1302).
 *
 * Called AFTER the park transition and its state frame: the person watching
 * sees "waiting for you" immediately and the reflection call happens behind
 * that, so a slow model never delays the hand-back. Every failure is swallowed
 * — a run that parked correctly must not be rewritten as a failed one because
 * a bonus model call timed out — but it is swallowed LOUDLY, as a
 * `memories_proposed`/failed activity line, so a run that quietly stopped
 * learning is visible where the rest of its work is.
 *
 * Durable activity only, deliberately: unlike a draft, a proposal is reviewed
 * in the Memory tab rather than in the live editor, so there is nothing for a
 * live frame to update mid-park.
 */
async function reflectOnParkedRun(deps: TickDeps, run: ContextualRun): Promise<void> {
  const record = async (count: number, failed: boolean): Promise<void> => {
    try {
      await persistContextualProgressFrame(
        deps.db,
        { projectId: run.projectId, fileId: run.fileId },
        { type: "contextual.memories", runId: run.id, count, ...(failed ? { failed } : {}) },
      )
    } catch (err) {
      console.warn(`[contextual] reflection activity append failed for run ${run.id}:`, err)
    }
  }
  try {
    const staged = await reflectAtPark({ db: deps.db, run, llm: deps.llm })
    if (staged > 0) await record(staged, false)
  } catch (err) {
    console.warn(`[contextual] park reflection failed for run ${run.id}:`, err)
    await record(0, true)
  }
}

/**
 * Process ONE WAVE of the run — up to `concurrency` spans driven at the same
 * time — then return whether the caller's loop should continue.
 *
 * Spans are independent by construction: the only cross-span edge is
 * `loadNeighborBriefs`, which reads APPROVED briefs only, so nothing a wave
 * produces feeds anything else in the same wave. Ordering them was buying
 * nothing but wall-clock.
 *
 * Durability is unchanged: the cursor advances past the whole wave in ONE
 * guarded write, so a crash mid-wave replays that wave's spans (re-proposing
 * drafts is idempotent per cell) and never skips one.
 */
export async function runOneTick(deps: TickDeps): Promise<TickResult> {
  const { db, runId } = deps
  const externalNotify = deps.notify ?? (async () => {})
  const run = await getRun(db, runId)
  if (!run) return { continueRun: false, status: "not_found" }
  const notify = async (frame: ContextualProgressFrame): Promise<void> => {
    try {
      await persistContextualProgressFrame(
        db,
        { projectId: run.projectId, fileId: run.fileId },
        frame,
      )
    } catch (err) {
      // Observability is durable when healthy, never a control dependency.
      // In particular, a code-before-migration deploy must not fail a span.
      console.warn(`[contextual] activity append failed for run ${run.id}/${frame.type}:`, err)
    }
    try {
      await externalNotify(frame)
    } catch (err) {
      // The relay is a live-view optimization. Snapshot/activity persistence
      // remains authoritative, so a collaborator broadcast outage must never
      // turn otherwise valid drafting work into a failed passage.
      console.warn(`[contextual] live notification failed for run ${run.id}/${frame.type}:`, err)
    }
  }

  // Pause/terminate honoured at the span edge — never mid-span.
  if (run.status === "pausing") {
    const t = await confirmPause(db, runId)
    if (t.status === "ok") await notify(runStateFrame(t.run))
    return { continueRun: false, status: "paused" }
  }
  if (run.status !== "running") {
    return { continueRun: false, status: run.status }
  }

  // Scope + cursor. Pairs are re-read every wave (cells move under the run);
  // seeds are pinned in the cursor so segmentation never shifts mid-run.
  const [pairs, excludedCellIds] = await Promise.all([
    selectCellPairs(db, run.projectId, { fileId: run.fileId, laneId: run.laneId, r2: deps.r2 }),
    findProposedCellsFromOtherRuns(db, {
      projectId: run.projectId,
      fileId: run.fileId,
      runId: run.id,
      laneId: run.laneId,
    }),
  ])
  let cursor = run.spanCursor
  if (!cursor) {
    // First wave: settle the segmentation, then rotate it so work starts where
    // the user was last looking (run.anchorCellId, set at start). Read once
    // here, not per wave — the cursor is derived once and then pinned.
    const seeds = orderSeedsFromAnchor(
      await resolveSpanSeeds(db, run.projectId, run.fileId, pairs, undefined, deps.r2),
      run.anchorCellId,
      pairs,
    )
    cursor = { seeds, nextIndex: 0 }
    const updated = await setSpanCursor(db, runId, cursor)
    if (updated) await notify(runStateFrame(updated))
  }

  // Steering (directions + refresh_span re-enqueues) before picking the wave.
  const steering = await consumeSteering(db, run, cursor)
  if (steering.refreshedSeeds.length > 0) {
    cursor = { seeds: [...cursor.seeds, ...steering.refreshedSeeds], nextIndex: cursor.nextIndex }
    await setSpanCursor(db, runId, cursor)
  }

  if (cursor.nextIndex >= cursor.seeds.length) {
    // Exhausted work parks so successful drafts stay reviewable on a live run.
    // A run that produced nothing at all still fails, so Play can start fresh.
    const t = run.failedSpans > 0 && run.doneSpans === 0
      ? await failRun(db, runId, run.lastError ?? "One or more passages need attention.")
      : await parkRun(db, runId, "work_exhausted")
    if (t.status === "ok") await notify(runStateFrame(t.run))
    if (t.status === "ok" && t.run.status === "parked") {
      await reflectOnParkedRun(deps, t.run)
    }
    return { continueRun: false, status: t.status === "ok" ? t.run.status : run.status }
  }

  // ── Trust gate (AQU-1300) ────────────────────────────────────────────────
  // There IS more work past this point, so both checks below park with
  // `awaiting_input` — "waiting for you", never "all done".
  //
  // Honoured at the span edge, alongside pause/terminate, and before any model
  // call: the whole value of a budget is that spending stops BEFORE the spend.
  //
  // An unanswered question wins over remaining allowance. Drafting on past it
  // buries the question under work built on the assumption it was answered one
  // particular way, which is worse than not drafting at all.
  const openDecision = await findOpenDecisionForRun(db, {
    projectId: run.projectId,
    runId: run.id,
  })
  if (openDecision) {
    const t = await parkRun(db, runId, "awaiting_input")
    if (t.status === "ok") await notify(runStateFrame(t.run))
    if (t.status === "ok" && t.run.status === "parked") {
      await reflectOnParkedRun(deps, t.run)
    }
    return { continueRun: false, status: t.status === "ok" ? t.run.status : run.status }
  }
  // `null` is unlimited (explicit "translate everything", and every run created
  // before this shipped). Only a real, spent budget parks.
  if (run.spanAllowance !== null && run.spanAllowance <= 0) {
    const t = await parkRun(db, runId, "awaiting_input")
    if (t.status === "ok") await notify(runStateFrame(t.run))
    if (t.status === "ok" && t.run.status === "parked") {
      await reflectOnParkedRun(deps, t.run)
    }
    return { continueRun: false, status: t.status === "ok" ? t.run.status : run.status }
  }

  // Spans WILL run this wave — the queued directions now take effect, so
  // consume them (exactly-once across waves).
  if (steering.directionIds.length > 0) {
    await markSteeringConsumed(db, steering.directionIds)
  }

  // Per-run context is loaded ONCE and shared by every span in the wave
  // (it was re-fetched per span before, which was pure overhead).
  const ctx = await loadProjectContext(db, run.projectId, {
    laneId: run.laneId,
    targetLang: run.targetLang,
  })
  // AQU-2342: the analyzer's layer above is the same instructions text the
  // performer carries (it used to be the brief's L1 summary alone).
  const layerAbove: LayerAboveBlock[] = ctx.translationInstructions
    ? [{ ref: "project-instructions", text: ctx.translationInstructions }]
    : []
  // AQU-609: lane-scoped rules only constrain their own lane's drafts.
  // AQU-2342: the org's rules are checked and hinted too, after the project's.
  const rules: LintRule[] = rulesForLane([...ctx.authoredRules, ...(ctx.orgRules ?? [])], run.targetLang)
  // AQU-1690: Bible data for the wave, loaded once beside the project context.
  const bible = await prepareBibleWave(deps.bible, {
    pairs,
    profile: ctx.languageProfile,
    concepts: ctx.concepts,
    // AQU-1699: the decisions and source language that give each name its agreed rendering.
    facts: ctx.projectFacts,
    sourceLanguage: ctx.sourceLanguage,
    multiLane: ctx.multiLane,
  })
  // A Language-profile slot the pack needs and the project lacks: ask once per
  // run, without parking it (runId: null).
  if (bible.state === "ready" && bible.data.checks && deps.bible?.raisedFactKeys) {
    await raiseBibleFactQuestions(db, {
      projectId: run.projectId,
      fileId: run.fileId,
      data: bible.data,
      raised: deps.bible.raisedFactKeys,
    })
  }
  const shared: RunContext = {
    ctx,
    rules,
    pairs,
    layerAbove,
    excludedCellIds,
    bible,
    scope: {
      projectId: run.projectId,
      fileId: run.fileId,
      targetLang: run.targetLang,
      orderedCellIds: pairs.map((p) => p.cellId),
      untranslatedCellIds: pairs
        .filter((p) => !p.target.trim() && !excludedCellIds.has(p.cellId))
        .map((p) => p.cellId),
      fileKind: "",
    },
  }

  // The allowance caps the WAVE, not just the loop: a run with one span of
  // budget must draft one passage, not a wave of six and then notice. This is
  // the only place wave width and budget meet, and the budget always wins.
  const unspent = cursor.seeds.length - cursor.nextIndex
  const remaining = run.spanAllowance === null
    ? unspent
    : Math.min(unspent, run.spanAllowance)
  const width = Math.max(1, Math.min(deps.concurrency ?? waveSize(remaining), remaining))
  const wave = cursor.seeds.slice(cursor.nextIndex, cursor.nextIndex + width)

  // Heartbeat before a long wave so the stranded-run sweeper doesn't mistake
  // work in flight for a dead driver.
  await touchRun(db, runId)

  // One lane's unexpected throw must cost exactly one span. Without this
  // catch a single rejection takes down `Promise.all`, so the wave's other
  // spans lose their work AND the cursor never advances — the run would
  // replay the same failing wave forever instead of recording the failure and
  // moving on. `processSpan` already handles pipeline errors; this covers the
  // paths outside it (a throwing progress reporter, a dropped connection).
  const outcomes = await Promise.all(
    wave.map((storedSeed) =>
      processSpan(deps, run, shared, storedSeed, steering.directions, notify).catch(
        (err: unknown): SpanOutcome => ({
          outcome: "failed",
          lastError: (err instanceof Error ? err.message : String(err)).slice(0, 2000),
        }),
      ),
    ),
  )

  const reports = outcomes.flatMap((o) => (o.report ? [o.report] : []))
  const doneCount = outcomes.filter((o) => o.outcome === "done").length
  const failedCount = outcomes.filter((o) => o.outcome === "failed").length
  const lastError = outcomes.filter((o) => o.lastError).map((o) => o.lastError).pop() ?? null

  // A blocked seed is work not done. Move only those seeds to the front of
  // the unprocessed tail; successful siblings stay counted and are never
  // replayed. This preserves wave concurrency without duplicating seeds or
  // inflating totalSpans.
  const completedWaveSeeds = wave.filter((_, i) => outcomes[i].outcome !== "blocked")
  const blockedWaveSeeds = wave.filter((_, i) => outcomes[i].outcome === "blocked")
  const advanced: SpanCursor = blockedWaveSeeds.length > 0
    ? {
        seeds: [
          ...cursor.seeds.slice(0, cursor.nextIndex),
          ...completedWaveSeeds,
          ...blockedWaveSeeds,
          ...cursor.seeds.slice(cursor.nextIndex + wave.length),
        ],
        nextIndex: cursor.nextIndex + completedWaveSeeds.length,
      }
    : { seeds: cursor.seeds, nextIndex: cursor.nextIndex + wave.length }
  const after = await recordWaveOutcome(db, runId, {
    cursor: advanced,
    doneCount,
    failedCount,
    unitsUsed: reports.reduce((n, r) => n + r.unitsUsed, 0),
    callsUsed: reports.reduce((n, r) => n + r.callsUsed, 0),
    lastError,
    steeringCursor: new Date().toISOString(),
    // Debit only the spans that actually ran. A blocked span produced a
    // question rather than a passage, and the cursor rewinds it to the front of
    // the tail — charging for it would make the user pay twice for one passage.
    spansProcessed: completedWaveSeeds.length,
  })

  const lastReport = reports[reports.length - 1]
  const result = (continueRun: boolean, status: string): TickResult => ({
    continueRun,
    status,
    ...(lastReport ? { report: lastReport } : {}),
    ...(reports.length > 0 ? { reports } : {}),
  })

  // Continue only while the run is STILL running (a pause/terminate landed
  // mid-wave loses nothing). A pause needs acknowledgement at THIS edge:
  // returning `pausing` would stop the loop and strand the run because the
  // sweeper intentionally adopts only running/parked work.
  let fresh = after ?? (await getRun(db, runId))
  if (fresh?.status === "pausing") {
    const paused = await confirmPause(db, runId)
    if (paused.status === "ok") {
      await notify(runStateFrame(paused.run))
      return result(false, "paused")
    }
    // A hard terminate can win between the wave write and confirmation. Do
    // not publish the stale pausing snapshot in that case.
    fresh = await getRun(db, runId)
    return result(false, fresh?.status ?? "not_found")
  }
  const firstBlocked = outcomes.find((outcome) => outcome.outcome === "blocked")
  if (fresh?.status === "running" && firstBlocked?.report?.decisionRequired) {
    const decision = await raiseDecisionOnce(db, {
      projectId: run.projectId,
      runId: run.id,
      fileId: run.fileId,
      spanId: firstBlocked.report.spanId,
      cellIds: firstBlocked.report.decisionRequired.cellIds,
      reason: firstBlocked.report.decisionRequired.reason,
      blastRadius: firstBlocked.report.decisionRequired.cellIds.length,
    })
    const waiting = await blockRunOnDecision(db, runId, decision.id)
    if (waiting.status === "ok") {
      await notify(runStateFrame(waiting.run))
      return result(false, "waiting")
    }
    fresh = await getRun(db, runId)
    return result(false, fresh?.status ?? "not_found")
  }
  if (after) await notify(runStateFrame(after))
  if (fresh?.status === "running" && advanced.nextIndex >= advanced.seeds.length) {
    // Mixed success parks with failedSpans as the attention signal. A run
    // that staged nothing still fails so retry can start a new run.
    const t = fresh.failedSpans > 0 && fresh.doneSpans === 0
      ? await failRun(db, runId, fresh.lastError ?? "One or more passages need attention.")
      : await parkRun(db, runId, "work_exhausted")
    if (t.status === "ok") await notify(runStateFrame(t.run))
    if (t.status === "ok" && t.run.status === "parked") {
      await reflectOnParkedRun(deps, t.run)
    }
    return result(false, t.status === "ok" ? t.run.status : fresh.status)
  }
  // Allowance spent with work still queued: park here rather than leaving the
  // driver to loop once more and discover it. Same outcome, but the parked
  // frame reaches the UI now instead of after another round-trip — and the run
  // never reports `continueRun: true` when it has already decided to stop.
  if (fresh?.status === "running" && fresh.spanAllowance !== null && fresh.spanAllowance <= 0) {
    const t = await parkRun(db, runId, "awaiting_input")
    if (t.status === "ok") await notify(runStateFrame(t.run))
    if (t.status === "ok" && t.run.status === "parked") {
      await reflectOnParkedRun(deps, t.run)
    }
    return result(false, t.status === "ok" ? t.run.status : fresh.status)
  }
  const more = fresh !== null && fresh.status === "running"
  return result(more, fresh?.status ?? "not_found")
}
