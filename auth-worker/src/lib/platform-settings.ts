// Global, runtime-editable platform config — the store behind the hardened
// admin console's Settings tab (routes/admin.ts) and the chat/agent model +
// budget resolution (routes/chat.ts, routes/agent.ts, lib/ai-budget.ts).
//
// Design mirrors org_settings (routes/org-settings.ts): one versioned JSON row
// with optimistic-concurrency writes. The difference is scope — there is only
// ever ONE row (id = 1), holding platform-wide defaults.
//
// Every key is optional; an unset key means "fall back to the wrangler.toml env
// var / hardcoded default" at the read site. So configuring nothing keeps the
// exact behaviour we had before this store existed.
//
// HOT PATH: getPlatformSettingsCached() is read on every chat/agent request, so
// it caches in-isolate for ~30s (no KV is available to this worker). The
// tradeoff: a settings change propagates within TTL_MS. The cache is bypassed
// under ENVIRONMENT=test so PGlite truncation between tests can't leak stale
// settings, and is invalidated immediately on save.

import type { Env } from "../types"
import type { FieldPlanSettings } from "./billing/plans"

/**
 * Champion/challenger experiment on the platform-default chat model. While
 * enabled, `trafficPct`% of default-model requests are served by
 * `challengerModel` instead of defaultLlmModel; every assigned request is
 * logged to model_ab_events with its arm so outcomes can be compared in the
 * admin console. Explicit (non-default) model requests are never reassigned.
 */
export interface AbTestConfig {
  enabled: boolean
  challengerModel: string
  /** 0–100: share of default-model traffic routed to the challenger. */
  trafficPct: number
}

/**
 * A platform admin's model pin for one project. Each role is optional: an
 * unset role keeps using the platform-wide model for that role.
 */
export interface ProjectModelOverride {
  /** Served when this project's chat/drafting request asks for the default;
   *  also its smart-edit and transcript-cleanup calls. */
  chatModel?: string
  /** The translation agent, its draft tool, DraftCells and the brief summary. */
  agentModel?: string
}

export interface PlatformSettings {
  /** Default model for /chat/completions when the client sends ""/"default"/"free-tier". */
  defaultLlmModel?: string
  /** Model the translation agent runs on (routes/agent.ts). */
  agentModel?: string
  /** Model the agent's server-side `draft` tool translates with (falls back
   *  to the agent model — the orchestrator can stay cheap while drafting
   *  quality comes from a stronger model). */
  agentDraftModel?: string
  /** Autopilot FAST tier — summarize, the support check, passage detection.
   *  These are the cheap-judgment nodes the tier split exists for, so this is
   *  the single highest-leverage model setting on the platform. Unset means
   *  the CONTEXTUAL_FAST_MODEL env var, then the product default. */
  contextualFastModel?: string
  /** Autopilot DEEP tier — the adversarial verifier stances. Unset means the
   *  CONTEXTUAL_DEEP_MODEL env var, then the mid (drafting) model. */
  contextualDeepModel?: string
  /** Allowlist of model IDs accepted by the AI guard (lib/ai-budget.ts). */
  allowedModels?: string[]
  /** Max AI requests per user per UTC day. */
  aiUserDailyLimit?: number
  /** Aggregate AI requests across all users per UTC day. */
  aiGlobalDailyLimit?: number
  /** When true, the AI budget is enforced with 429s instead of log-only. */
  aiBudgetEnforce?: boolean
  /** Platform-wide daily AI spend ceiling in US dollars (AQU-1869). Read by
   *  db/shared/ai-spend-ceiling.ts, which parses this one key out of the blob
   *  itself so sync-worker's paid paths (TTS, voice-convert, diarization) obey
   *  the same admin-set number. A negative value switches the ceiling off;
   *  unset falls back to the AI_DAILY_SPEND_CEILING_USD env var. */
  aiDailySpendCeilingUsd?: number
  /** Champion/challenger A/B experiment on the default chat model. */
  abTest?: AbTestConfig
  /** Per-project model pins, keyed by project id (lib/project-models.ts).
   *  Kept here, not in project_settings, because project members can write
   *  that blob and this choice spends the platform's key: only the admin
   *  console may set it. Every value must be in the allowed-models list. */
  projectModels?: Record<string, ProjectModelOverride>
  /** Field Plan catalog overrides (amounts + Stripe price ids). */
  fieldPlan?: FieldPlanSettings
}

export interface PlatformSettingsRecord {
  settings: PlatformSettings
  version: number
  updatedAt: string | null
  updatedBy: number | null
}

interface PlatformSettingsRow {
  id: number
  settings: string
  version: number
  updated_at: string | null
  updated_by: number | null
}

/** Parse the stored JSON blob, keeping only well-typed known keys. */
function parseSettings(raw: string): PlatformSettings {
  let obj: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    obj =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {}
  } catch {
    return {}
  }
  const out: PlatformSettings = {}
  if (typeof obj.defaultLlmModel === "string") out.defaultLlmModel = obj.defaultLlmModel
  if (typeof obj.agentModel === "string") out.agentModel = obj.agentModel
  if (typeof obj.agentDraftModel === "string") out.agentDraftModel = obj.agentDraftModel
  // Empty strings are how the admin console CLEARS an optional tier; a stored
  // "" would otherwise beat the env fallback and pin the tier to nothing.
  if (typeof obj.contextualFastModel === "string" && obj.contextualFastModel) {
    out.contextualFastModel = obj.contextualFastModel
  }
  if (typeof obj.contextualDeepModel === "string" && obj.contextualDeepModel) {
    out.contextualDeepModel = obj.contextualDeepModel
  }
  if (Array.isArray(obj.allowedModels)) {
    out.allowedModels = obj.allowedModels.filter((m): m is string => typeof m === "string")
  }
  if (typeof obj.aiUserDailyLimit === "number") out.aiUserDailyLimit = obj.aiUserDailyLimit
  if (typeof obj.aiGlobalDailyLimit === "number") out.aiGlobalDailyLimit = obj.aiGlobalDailyLimit
  if (typeof obj.aiBudgetEnforce === "boolean") out.aiBudgetEnforce = obj.aiBudgetEnforce
  if (typeof obj.aiDailySpendCeilingUsd === "number") {
    out.aiDailySpendCeilingUsd = obj.aiDailySpendCeilingUsd
  }
  const ab = obj.abTest
  if (ab && typeof ab === "object" && !Array.isArray(ab)) {
    const a = ab as Record<string, unknown>
    if (
      typeof a.enabled === "boolean" &&
      typeof a.challengerModel === "string" &&
      typeof a.trafficPct === "number"
    ) {
      out.abTest = {
        enabled: a.enabled,
        challengerModel: a.challengerModel,
        trafficPct: Math.min(100, Math.max(0, a.trafficPct)),
      }
    }
  }
  const pm = obj.projectModels
  if (pm && typeof pm === "object" && !Array.isArray(pm)) {
    const projectModels: Record<string, ProjectModelOverride> = {}
    for (const [projectId, raw] of Object.entries(pm as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue
      const r = raw as Record<string, unknown>
      const override: ProjectModelOverride = {}
      if (typeof r.chatModel === "string" && r.chatModel) override.chatModel = r.chatModel
      if (typeof r.agentModel === "string" && r.agentModel) override.agentModel = r.agentModel
      if (Object.keys(override).length > 0) projectModels[projectId] = override
    }
    if (Object.keys(projectModels).length > 0) out.projectModels = projectModels
  }
  const fp = obj.fieldPlan
  if (fp && typeof fp === "object" && !Array.isArray(fp)) {
    const f = fp as Record<string, unknown>
    const fieldPlan: FieldPlanSettings = {}
    if (typeof f.freeWeeklyAllowance === "number") fieldPlan.freeWeeklyAllowance = f.freeWeeklyAllowance
    if (typeof f.freeWeeklyRawUsd === "number") fieldPlan.freeWeeklyRawUsd = f.freeWeeklyRawUsd
    if (typeof f.teamMultipleOfFree === "number") fieldPlan.teamMultipleOfFree = f.teamMultipleOfFree
    if (typeof f.priceCents === "number") fieldPlan.priceCents = f.priceCents
    if (typeof f.includedWords === "number") fieldPlan.includedWords = f.includedWords
    if (typeof f.addonWords === "number") fieldPlan.addonWords = f.addonWords
    if (typeof f.addonPriceCents === "number") fieldPlan.addonPriceCents = f.addonPriceCents
    if (typeof f.talkToUsWordsPerYear === "number") fieldPlan.talkToUsWordsPerYear = f.talkToUsWordsPerYear
    if (typeof f.intervalDays === "number") fieldPlan.intervalDays = f.intervalDays
    if (typeof f.stripePriceField === "string") fieldPlan.stripePriceField = f.stripePriceField
    if (typeof f.stripePriceAddon === "string") fieldPlan.stripePriceAddon = f.stripePriceAddon
    if (typeof f.wordsPerCredit === "number") fieldPlan.wordsPerCredit = f.wordsPerCredit
    if (typeof f.exploreCreditsPerCycle === "number") fieldPlan.exploreCreditsPerCycle = f.exploreCreditsPerCycle
    if (typeof f.fieldCreditsPerCycle === "number") fieldPlan.fieldCreditsPerCycle = f.fieldCreditsPerCycle
    if (typeof f.addonCredits === "number") fieldPlan.addonCredits = f.addonCredits
    if (typeof f.enterpriseCreditsPerLanguagePerYear === "number") {
      fieldPlan.enterpriseCreditsPerLanguagePerYear = f.enterpriseCreditsPerLanguagePerYear
    }
    if (Object.keys(fieldPlan).length > 0) out.fieldPlan = fieldPlan
  }
  return out
}

/** Read the single platform_settings row (id = 1); empty record if none yet. */
export async function loadPlatformSettings(env: Env): Promise<PlatformSettingsRecord> {
  const row = await env.AQUILLA_PG.prepare(
    `SELECT id, settings, version, updated_at, updated_by
       FROM platform_settings
      WHERE id = 1`,
  ).first<PlatformSettingsRow>()

  if (!row) return { settings: {}, version: 0, updatedAt: null, updatedBy: null }
  return {
    settings: parseSettings(row.settings),
    version: row.version,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  }
}

// ── Hot-path cache (in-isolate, ~30s) ────────────────────────────────────────

const TTL_MS = 30_000
let cache: { value: PlatformSettings; at: number } | null = null
let inflight: Promise<PlatformSettings> | null = null

/**
 * Cached settings read for the chat/agent hot path. Bypasses the cache under
 * ENVIRONMENT=test (PGlite resets between tests). On a read error it degrades
 * to {} (env fallbacks apply downstream) without poisoning the cache.
 */
export async function getPlatformSettingsCached(env: Env): Promise<PlatformSettings> {
  if (env.ENVIRONMENT === "test") {
    return (await loadPlatformSettings(env)).settings
  }
  const now = Date.now()
  if (cache && now - cache.at < TTL_MS) return cache.value
  if (inflight) return inflight
  inflight = loadPlatformSettings(env)
    .then((rec) => {
      cache = { value: rec.settings, at: Date.now() }
      return rec.settings
    })
    .catch((err) => {
      console.error("[platform-settings] load failed (using env fallbacks):", err)
      return {} as PlatformSettings
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

/** Drop the in-isolate cache so the next read re-fetches. Called on save. */
export function invalidatePlatformSettingsCache(): void {
  cache = null
  inflight = null
}

export type SavePlatformSettingsResult =
  | { ok: true; record: PlatformSettingsRecord }
  | { ok: false; conflict: PlatformSettingsRecord }

/**
 * Shallow-merge `patch` into the stored settings under an optimistic-version
 * guard (mirrors org-settings). Returns { ok: false, conflict } on a version
 * mismatch so the caller can 409 with the current row.
 */
export async function savePlatformSettings(
  env: Env,
  patch: PlatformSettings,
  ifMatchVersion: number,
  userId: number,
): Promise<SavePlatformSettingsResult> {
  const current = await loadPlatformSettings(env)
  if (ifMatchVersion !== current.version) {
    return { ok: false, conflict: current }
  }

  const merged: PlatformSettings = { ...current.settings, ...patch }
  // An empty string in the patch means CLEAR, not "store an empty value":
  // optional keys (the contextual tiers) are unset by sending "", and leaving
  // the empty string in the blob would keep a dead key in the row forever.
  // Keys whose schema forbids "" are unaffected.
  for (const [key, value] of Object.entries(merged)) {
    if (value === "") delete merged[key as keyof PlatformSettings]
  }
  const json = JSON.stringify(merged)
  const newVersion = current.version + 1

  if (current.updatedAt == null) {
    try {
      await env.AQUILLA_PG.prepare(
        `INSERT INTO platform_settings (id, settings, version, updated_by)
         VALUES (1, ?, ?, ?)`,
      )
        .bind(json, newVersion, userId)
        .run()
    } catch {
      // Concurrent insert won the race — surface the fresh row as a conflict.
      return { ok: false, conflict: await loadPlatformSettings(env) }
    }
  } else {
    const result = await env.AQUILLA_PG.prepare(
      `UPDATE platform_settings
          SET settings = ?, version = version + 1, updated_at = now(), updated_by = ?
        WHERE id = 1 AND version = ?`,
    )
      .bind(json, userId, ifMatchVersion)
      .run()
    const changes = result.meta?.changes
    if (typeof changes === "number" && changes === 0) {
      return { ok: false, conflict: await loadPlatformSettings(env) }
    }
  }

  invalidatePlatformSettingsCache()
  return { ok: true, record: await loadPlatformSettings(env) }
}
