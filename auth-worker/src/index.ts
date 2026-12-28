import accountSecurityRoutes from "./routes/account-security"
import coursesRoutes from "./routes/courses"
// aquilla-identity (Phase D) — full identity worker for the codex-web frontend.
//
// Promoted from stub auth surface to the complete identity + project surface.
// Legacy frontier-server is no longer part of the codex-web runtime.
//
// Routes:
//   POST /api/v2/auth/register
//   POST /api/v2/auth/token
//   GET  /api/v2/auth/me
//   PATCH /api/v2/auth/me      (preferences only; username/password blocked — AQU-436)
//   GET  /api/v2/auth/me/preferences
//   PATCH /api/v2/auth/me/preferences   (merges only the keys sent — AQU-2264)
//   GET  /api/v2/auth/activity-log
//   POST /api/v2/auth/password-reset/request
//   POST /api/v2/auth/password-reset/verify
//   POST /api/v2/auth/password-reset/reset
//   POST /api/v2/sync-token
//   GET  /api/v2/users/lookup
//   GET  /api/v2/users/search
//   GET  /api/v2/orgs/me
//   DELETE /api/v2/orgs/:orgId   (owner; 409 while any project row remains)
//   GET  /api/v2/orgs/:orgId/deleted-files
//   GET  /api/v2/orgs/:orgId/members
//   POST /api/v2/orgs/:orgId/members
//   DELETE /api/v2/orgs/:orgId/members/:userId
//   GET  /api/v2/orgs/:orgId/members/:userId/projects
//   GET  /api/v2/orgs/:orgId/invites
//   POST /api/v2/projects
//   GET  /api/v2/projects
//   GET  /api/v2/projects/:projectId
//   POST /api/v2/projects/:projectId/archive
//   DELETE /api/v2/projects/:projectId/archive
//   GET  /api/v2/projects/:projectId/members
//   POST /api/v2/projects/:projectId/members
//   DELETE /api/v2/projects/:projectId/members/:userId
//   POST /api/v2/projects/:projectId/members/:userId/revoke-all
//   DELETE /api/v2/projects/:projectId/files/:fileId
//   POST /api/v2/projects/:projectId/invites
//   GET  /api/v2/projects/invite-preview/:token
//   POST /api/v2/projects/accept-invite
//   DELETE /api/v2/projects/:projectId/invites/:token
//   GET  /api/v2/projects/:projectId/settings
//   PUT  /api/v2/projects/:projectId/settings
//   POST /api/v2/projects/:projectId/link-source
//   POST /api/v2/projects/:projectId/detach-source
//   GET  /api/v2/projects/:projectId/downstreams
//   DELETE /api/v2/projects/:projectId
//   POST /api/v2/invites/multi
//   GET  /api/v2/invites/:token/preview
//   POST /api/v2/invites/:token/accept
//   GET  /api/v2/admin/me          (ADMIN_EMAILS only)
//   GET  /api/v2/admin/overview    (ADMIN_EMAILS only)
//   GET  /api/v2/admin/orgs        (ADMIN_EMAILS only)
//   GET  /api/v2/admin/users       (ADMIN_EMAILS only)
//   GET  /api/v2/admin/projects    (ADMIN_EMAILS only)
//   GET  /api/v2/admin/activity    (ADMIN_EMAILS only)
//   GET  /api/v2/health
//   POST /api/v2/contact/book-call (public — marketing homepage form)
//   POST /api/v2/contact/newsletter (public — partner-letter request form)
//   POST /__test__/reset (WRANGLER_LOCAL only)
//   POST /__dev__/seed   (WRANGLER_LOCAL only)
//   POST /__dev__/login  (WRANGLER_LOCAL only)

import { Hono } from "hono"
import type { Env, Variables } from "./types"
import authRoutes from "./routes/auth"
import emailChangeRoutes from "./routes/email-change"
import googleLoginRoutes, { pruneSocialLoginFlows } from "./routes/oauth-google"
import syncTokenRoutes from "./routes/sync-token"
import projectsRoutes from "./routes/projects"
import projectMembersRoutes from "./routes/project-members"
import memberScopesRoutes from "./routes/member-scopes"
import projectSettingsRoutes from "./routes/project-settings"
import projectTtsSettingsRoutes from "./routes/project-tts-settings"
import orgSettingsRoutes from "./routes/org-settings"
import sourceLinkingRoutes from "./routes/source-linking"
import mergeSiblingRoutes from "./routes/merge-sibling"
import invitesRoutes from "./routes/invites"
import accessLinksRoutes from "./routes/access-links"
import orgsRoutes from "./routes/orgs"
import usersRoutes from "./routes/users"
import meRoutes from "./routes/me"
import accessRoutes from "./routes/access"
import orgCommentsRoutes from "./routes/org-comments"
import orgAccessRoutes from "./routes/org-access"
import orgAccountsRoutes from "./routes/org-accounts"
import orgAccessLaneRoutes from "./routes/org-access-lanes"
import orgAccessPersonRoutes from "./routes/org-access-person"
import orgFilesRoutes from "./routes/org-files"
import orgFontsRoutes from "./routes/org-fonts"
import orgImageRoutes from "./routes/org-image"
import accessAuditRoutes from "./routes/access-audit"
import adminRoutes from "./routes/admin"
import testResetRoutes from "./routes/test-reset"
import devSeedRoutes from "./routes/dev-seed"
import marketingSeedRoutes from "./routes/marketing-seed"
import chatRoutes from "./routes/chat"
import transcriptionRoutes from "./routes/transcription"
import agentRoutes from "./routes/agent"
import aiDraftInternalRoutes from "./routes/ai-draft-internal"
import aiBriefInternalRoutes from "./routes/ai-brief-internal"
import aiSeamsRoutes from "./routes/ai-seams"
import aiPassageTagsRoutes from "./routes/ai-passage-tags"
import aiSmartEditsRoutes from "./routes/ai-smart-edits"
import aiTranscriptCleanupRoutes from "./routes/ai-transcript-cleanup"
import aiHarmonizeRoutes from "./routes/ai-harmonize"
import aquiferRoutes from "./routes/aquifer"
import parseDocumentRoutes from "./routes/parse-document"
import termbaseSubscriptionRoutes from "./routes/termbase-subscriptions"
import usageRoutes from "./routes/usage"
import credentialsRoutes from "./routes/credentials"
import agentConnectRoutes from "./routes/agent-connect"
import { mcpOAuthPublicRoutes, mcpOAuthConsentRoutes } from "./routes/mcp-oauth"
import changesetApprovalsRoutes from "./routes/changeset-approvals"
import importClassifyRoutes from "./routes/import-classify"
import importSandboxRoutes from "./routes/import-sandbox"
import importRecordingNamesRoutes from "./routes/import-recording-names"
import agentMemoryRoutes from "./routes/agent-memory"
import aiInterventionRoutes from "./routes/ai-interventions"
import sceneBriefRoutes from "./routes/scene-briefs"
import contextualRoutes from "./routes/contextual"
import contextualDecisionsRoutes from "./routes/contextual-decisions"
import contextualBibleCheckRoutes from "./routes/contextual-bible-check"
import teamRoutes from "./routes/team"
import teamHandoffRoutes from "./routes/team-handoffs"
import agentArtifactsRoutes from "./routes/agent-artifacts"
import toolsRoutes from "./routes/tools"
import agentSessionRoutes from "./routes/agent-sessions"
import { projectKnowledge, orgKnowledge } from "./routes/knowledge"
import knowledgeInternalRoutes from "./routes/knowledge-internal"
import projectInvitesInternalRoutes from "./routes/project-invites-internal"
import styleRulesRoutes from "./routes/style-rules"
import editHistoryRoutes from "./routes/edit-history"
import mondayRoutes from "./routes/monday"
import airtableRoutes from "./routes/airtable"
import langquestRoutes from "./routes/langquest"
import langquestConnectionRoutes from "./routes/langquest-connections"
import contactRoutes from "./routes/contact"
import feedbackRoutes from "./routes/feedback"
import billingWorkspaceRoutes from "./routes/billing-workspace"
import billingRoutes from "./routes/billing"
import { flushDirtyLinks } from "./lib/integrations/push"
import { createRequestMemo } from "./lib/request-memo"
import { pruneExpiredRevokedTokens } from "./utils/token-revocation"
import { pruneAuthRateLimitEvents } from "./utils/rate-limit"
import { pruneRateLimitCounters } from "../../db/shared/rate-limit"
import { pruneExpiredTraces } from "./lib/contextual/traces"
import { sweepContextualRunSteps } from "../../db/shared/contextual-run-steps"
import { startReactionRun, sweepStrandedContextualRuns, wakeReactionRun } from "./routes/contextual"
import { runReactSweep } from "./lib/react-loop"
import {
  deploymentEnvironmentError,
  scheduledDeploymentEnvironmentError,
} from "./environment-guard"

type HonoEnv = { Bindings: Env; Variables: Variables }

import { makePostgres } from "../../db/shim/postgres"
import { withEmailSuppressions } from "../../db/shared/email-suppressions"
import { setAccessGrantsMode } from "../../db/shared/project-roles"
import { sendTokenExpiryReminders } from "./lib/token-expiry-reminders"
import { sendScheduledRetentionReport } from "./lib/retention-cron"
import { importEmailSuppressions } from "./lib/email-suppression-import"
import { shipLog, shipErrorResponse } from "./posthog-logs"
import { redactLogPath } from "../../shared/log-path-redaction"
import { withStoreSecrets } from "../../db/shared/secrets-store-overlay"

const app = new Hono<HonoEnv>()

// CORS for browser callers. The frontend sends Authorization as a Bearer
// header, never cookies, so `Access-Control-Allow-Origin: *` is safe and
// avoids hard-coding preview / prod / local origins.
const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key, If-Match-Version, X-Artifact-Name, X-Doc-Name, X-Source-Language, X-Target-Language",
  // Model A/B assignment echo (routes/chat.ts) — the SPA reads these off the
  // completion response to attribute accept/edit outcomes to the served model.
  // Retry-After (AQU-1681): a batch transcription refused by the per-user
  // limit waits exactly as long as the limiter says, instead of guessing.
  "Access-Control-Expose-Headers": "X-AB-Request-Id, X-AB-Arm, X-AB-Model, Retry-After",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin",
}

// Secrets Store overlay (db/shared/secrets-store-overlay.ts): a binding named
// SS_<NAME> supplies env.<NAME>, so a secret can change in the store without a
// new Worker version. Registered first so every route, and every middleware
// below, reads the resolved values. The per-Worker secret stays the fallback.
app.use("*", async (c, next) => {
  c.env = await withStoreSecrets(c.env)
  await next()
})

// Workers Routes mount: this worker is routed under two prefixes on the
// api.aquilla.app subdomain — `/identity/*` for the identity surface
// (v1/v2 auth, orgs, projects, invites…) and `/chat/*` for the OpenRouter
// proxy (folded in from the former aquilla-chat-worker, 2026-05-26). Strip
// whichever prefix matched so the bare `/api/v1/…` / `/api/v2/…` paths
// declared on the routers work unchanged. Pre-migration these were
// `/api/identity` and `/api/chat` under the aquilla.app apex.
app.use("*", async (c, next) => {
  for (const prefix of ["/identity", "/chat"]) {
    if (c.req.path.startsWith(prefix)) {
      const url = new URL(c.req.url)
      url.pathname = url.pathname.slice(prefix.length) || "/"
      return app.fetch(new Request(url.toString(), c.req.raw), c.env, c.executionCtx)
    }
  }
  return next()
})

app.options("*", () => {
  return new Response(null, { status: 204, headers: CORS_HEADERS })
})

app.use("*", async (c, next) => {
  await next()
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    c.res.headers.set(k, v)
  }
})

// Baseline response hardening for an API that only ever returns JSON / SSE /
// downloads: no MIME sniffing, no Referer (several flows carry a token in the
// URL), and authenticated bodies are not heuristically cached by browsers or
// intermediaries unless a route opts in with its own Cache-Control.
app.use("*", async (c, next) => {
  await next()
  const h = c.res.headers
  h.set("X-Content-Type-Options", "nosniff")
  h.set("Referrer-Policy", "no-referrer")
  if (c.req.method !== "OPTIONS" && !h.has("Cache-Control")) h.set("Cache-Control", "no-store")
})

// Observability: ship 4xx/5xx responses and unhandled throws to PostHog Logs
// (fire-and-forget; no-op when POSTHOG_KEY is unset — see posthog-logs.ts).
// Hono throws on `c.executionCtx` when there is none (vitest calls
// app.fetch without a ctx), so resolve it defensively and fall back to
// un-awaited fire-and-forget.
const runInBackground = (c: { executionCtx: Pick<ExecutionContext, "waitUntil"> }, task: Promise<void>) => {
  try {
    c.executionCtx.waitUntil(task)
  } catch {
    void task
  }
}

// AQU-1005: requests slower than this are logged even when they SUCCEED —
// only-4xx/5xx logging left DB saturation invisible until it collapsed (the
// SPA aborts at 15s, and a client-aborted request produces no server error).
// A [slow-request] line — in `pnpm dev` output or PostHog Logs — is a defect
// to investigate, not noise.
const SLOW_REQUEST_MS = 5_000

app.use("*", async (c, next) => {
  const startedAt = Date.now()
  try {
    await next()
  } catch (err) {
    const path = redactLogPath(c.req.path)
    runInBackground(
      c,
      shipLog(c.env, "aquilla-identity", "error", `unhandled: ${c.req.method} ${path}`, {
        "http.method": c.req.method,
        "http.path": path,
        "http.duration_ms": Date.now() - startedAt,
        "error.message": err instanceof Error ? err.message : String(err),
      }),
    )
    throw err
  }
  const durationMs = Date.now() - startedAt
  if (durationMs >= SLOW_REQUEST_MS) {
    // OPS-42: `redactLogPath`, not `c.req.path` — [slow-request] fires on
    // SUCCESSFUL requests too and lands in Cloudflare Workers Logs, so an
    // access-link redeem that merely ran slowly would log a live token.
    const path = redactLogPath(c.req.path)
    console.warn(
      `[slow-request] ${c.req.method} ${path} took ${durationMs}ms (status ${c.res.status})`,
    )
    runInBackground(
      c,
      shipLog(c.env, "aquilla-identity", "warn", `slow: ${c.req.method} ${path} (${durationMs}ms)`, {
        "http.method": c.req.method,
        "http.path": path,
        "http.status": c.res.status,
        "http.duration_ms": durationMs,
      }),
    )
  }
  if (c.res.status >= 400) {
    runInBackground(c, shipErrorResponse(c.env, "aquilla-identity", c.req.raw, c.res))
  }
})

app.get("/", (c) =>
  c.json({
    name: "aquilla-identity",
    routes: [
      "/api/v2/auth/*",
      "/api/v2/courses/*",
      "/api/v2/sync-token",
      "/api/v2/users/*",
      "/api/v2/orgs/*",
      "/api/v2/projects/*",
      "/api/v2/invites/*",
      "/api/v2/admin/*",
      "/api/v2/contact/book-call",
      "/api/v2/contact/newsletter",
      "/api/v2/health",
      "/api/v1/chat/completions",
      "/api/v1/audio/transcriptions",
      "/api/v1/audio/transcriptions/warm",
      "/api/v1/audio/transcriptions/status",
      "/api/v1/chat/ab-feedback",
      "/api/v1/import/classify",
      "/api/v1/import/parse/:projectId",
      "/api/v1/ai/agent/run",
      "/api/v1/ai/seams/classify",
      "/api/v1/ai/passage-tags/classify",
    ],
  }),
)

app.get("/healthz", (c) => c.json({ ok: true }))

// Liveness probe for the frontend (replaces the old api.frontierrnd.com
// /api/v2/health that the AI controls used to gate on).
app.get("/api/v2/health", (c) => c.json({ ok: true, name: "aquilla-identity" }))

app.route("/api/v2/auth/email-change", emailChangeRoutes)
app.route("/api/v2/auth/security", accountSecurityRoutes)
app.route("/api/v2/auth/oauth/google", googleLoginRoutes)
app.route("/api/v2/auth", authRoutes)
// Aquilla Courseware progress and official Frontier R&D certificates (migration 0225).
app.route("/api/v2/courses", coursesRoutes)
// Legacy alias: old clients (and frontier-server-era tokens) still hit
// /api/v1/auth/* — keep the auth surface mounted there too.
app.route("/api/v1/auth", authRoutes)
app.route("/api/v2/sync-token", syncTokenRoutes)
app.route("/api/v2/users", usersRoutes)
app.route("/api/v2/users", accessRoutes)
app.route("/api/v2/me", meRoutes)
// An org's own image (q307). First at this prefix: its GET is public (an
// <img> sends no Authorization) and the routers below put authMiddleware on
// /api/v2/orgs/* with use("*").
app.route("/api/v2/orgs", orgImageRoutes)
app.route("/api/v2/orgs", orgCommentsRoutes)
app.route("/api/v2/orgs", orgAccessRoutes)
app.route("/api/v2/orgs", orgAccountsRoutes)
app.route("/api/v2/orgs", orgAccessLaneRoutes)
app.route("/api/v2/orgs", orgAccessPersonRoutes)
app.route("/api/v2/orgs", accessAuditRoutes)
app.route("/api/v2/orgs", orgSettingsRoutes)
// Org termbase publish/subscribe (migration 0030). Mounted under BOTH prefixes
// — /orgs/:orgId/published-termbases lives here, the rest under /projects/:id/
// termbase/*. The two path-spaces are disjoint so one router serves both.
app.route("/api/v2/orgs", termbaseSubscriptionRoutes)
app.route("/api/v2/orgs", orgsRoutes)
app.route("/api/v2/orgs", orgFilesRoutes)
app.route("/api/v2/orgs", orgFontsRoutes)
app.route("/api/v2/orgs", orgKnowledge)
// Platform-operator (site-wide admin) surface — cross-tenant.
// Gated by the ADMIN_EMAILS allowlist via requirePlatformAdmin (see
// routes/admin.ts); no-op for everyone not on the list.
app.route("/api/v2/admin", adminRoutes)
// Project-settings + source-linking surfaces are mounted as siblings to
// the main projects router so they live in their own files without colliding.
// AQU-180: project-members revoke-all endpoint (new file, doesn't touch projects.ts).
app.route("/api/v2/projects", projectMembersRoutes)
// AQU-553: per-member lane/file scopes (new file, doesn't touch projects.ts).
app.route("/api/v2/projects", memberScopesRoutes)
app.route("/api/v2/projects", projectSettingsRoutes)
// AQU-2940: per-item edits to voices and cast (new file; rows, not the document).
app.route("/api/v2/projects", projectTtsSettingsRoutes)
app.route("/api/v2/projects", sourceLinkingRoutes)
app.route("/api/v2/projects", mergeSiblingRoutes)
app.route("/api/v2/projects", termbaseSubscriptionRoutes)
// Agent memory + project brief (AQU-AGENT contracts §3). Sibling router — new
// file, doesn't touch projects.ts. Session-JWT authed; agent-channel semantics
// keyed off the x-aquilla-agent-run header (see routes/agent-memory.ts).
app.route("/api/v2/projects", agentMemoryRoutes)
// AI intervention audit trail (AQU-1656): prompts, outputs and examples
// behind each AI draft. Sibling router (routes/ai-interventions.ts).
app.route("/api/v2/projects", aiInterventionRoutes)
// Scene briefs (contextual translation pipeline §9). Sibling router — same
// agent-channel semantics as agent-memory (routes/scene-briefs.ts).
app.route("/api/v2/projects", sceneBriefRoutes)
// Decision 11: each person's undo history for a project, so it follows them
// between devices (routes/edit-history.ts, migration 0191).
app.route("/api/v2/projects", editHistoryRoutes)
// Contextual translation run engine (pipeline design §8, slice D1): durable
// Postgres-backed runs + steering + staged-draft review (routes/contextual.ts).
app.route("/api/v2/projects", contextualRoutes)
// Decision routes — the agent → user channel's HTTP surface (seam design
// §4.3). Sibling router — same base as contextual.ts (routes/contextual-decisions.ts).
app.route("/api/v2/projects", contextualDecisionsRoutes)
// AQU-1690: "Check with Bible data" over translated cells (routes/contextual-bible-check.ts).
app.route("/api/v2/projects", contextualBibleCheckRoutes)
// Durable team channel — the shared, project-scoped message store behind the
// one-channel agent workspace (routes/team.ts). Sibling router, same base as
// contextual.ts; the autopilot tick writes activity into it server-side.
app.route("/api/v2/projects", teamRoutes)
// Human-expert handoffs — the ask that runs the other way down that channel:
// a contributor needs a person, and the agent work waiting on the answer is
// resumed explicitly (AQU-1052, routes/team-handoffs.ts). Sibling router,
// same base.
app.route("/api/v2/projects", teamHandoffRoutes)
// Agent artifact upload — session-JWT attach-file path for the SPA agent
// composer; proxies bytes into the shared artifacts table + SNAPSHOTS R2 so
// the harness load_artifact tool can read them (routes/agent-artifacts.ts).
app.route("/api/v2/projects", agentArtifactsRoutes)
// Aquilla Tools (prototype): sandboxed, agent-built mini-apps (routes/tools.ts).
app.route("/api/v2/projects", toolsRoutes)
// Team chat history — the caller's own past agent conversations, listed and
// reopened (AQU-1653, routes/agent-sessions.ts). Sibling router, same base;
// read-only, and scoped to (project, user) so it never surfaces another
// member's chats.
app.route("/api/v2/projects", agentSessionRoutes)
// Knowledge base — project + org document upload/extract/index/read/search
// (routes/knowledge.ts). Org router mounted below with the other /api/v2/orgs
// sub-routers.
app.route("/api/v2/projects", projectKnowledge)
// Style-rule library + applicability graph (AQU-934 phase 2). Sibling router
// — propose CONTRIBUTOR+, review/applicability PROJECT_LEAD+, org rows
// read-only through project routes (routes/style-rules.ts).
app.route("/api/v2/projects", styleRulesRoutes)
app.route("/api/v2/projects", projectsRoutes)
// Multi-project invite surface.
app.route("/api/v2/invites", invitesRoutes)
// Public contact surface (marketing homepage "book a call" + partner-letter
// request forms) — no auth;
// honeypot + per-IP throttle inside (routes/contact.ts).
app.route("/api/v2/contact", contactRoutes)
// AQU-1028: in-app feedback (message + optional screenshot). Session JWT
// required, per-user throttle inside (routes/feedback.ts).
app.route("/api/v2/feedback", feedbackRoutes)
// Stripe Field Plan: org checkout/portal + unsigned webhook (signature-verified).
app.route("/api/v2", billingRoutes)
app.route("/api/v2", billingWorkspaceRoutes)
// AQU-626: per-user deep link + PIN (fresh-browser / diode-zone flow). Mint is
// project_lead-gated; redeem is public (the link + PIN is the credential).
app.route("/api/v2/access-links", accessLinksRoutes)
// Monday.com integration: org OAuth connection + per-project board links +
// push engine (routes/monday.ts). OAuth callback + inbound webhook routes are
// deliberately unauthenticated (browser redirect / Monday-signed JWT).
app.route("/api/v2/monday", mondayRoutes)
// Airtable integration (AQU-804): the same shape as Monday's, connected with a
// personal access token instead of OAuth. Its pushes ride Monday's triggers
// (lib/integrations/push.ts), including the sync-worker nudge above.
app.route("/api/v2/airtable", airtableRoutes)
app.route("/api/v2/langquest", langquestRoutes)
// Account-level LangQuest connections (one token per user per LangQuest org),
// which the project links above are made from.
app.route("/api/v2/langquest", langquestConnectionRoutes)
// External API credentials (PATs) for the Agent API (AQU-533 §2). Mint/list/
// revoke; live role is re-resolved on every downstream API call.
app.route("/api/v2/credentials", credentialsRoutes)
app.route("/api/v2/agent-connect", agentConnectRoutes)
// OAuth 2.1 + PKCE for MCP hosts (ChatGPT plugin, Claude, Codex): RFC 8414
// metadata, /oauth/authorize → SPA consent, /oauth/token → aqk_ credential.
// The consent page's session calls live under /api/v2/mcp-oauth.
app.route("/", mcpOAuthPublicRoutes)
app.route("/api/v2/mcp-oauth", mcpOAuthConsentRoutes)
// One-time human approval assertion for ask-mode changesets (AQU-533 §3).
// Browser-session-authenticated — distinct from the API-credential-gated
// agent surface in sync-worker's /api/v1/external/projects/*/changesets.
app.route("/api/v2/changesets", changesetApprovalsRoutes)

// Chat-completion proxy to OpenRouter (formerly aquilla-chat-worker). The
// path is kept at /api/v1/chat/completions so the codex-web client doesn't
// need to change — it just points VITE_CHAT_BASE at api.aquilla.app/chat.
app.route("/api/v1/chat", chatRoutes)
app.route("/api/v1/audio", transcriptionRoutes)
// Unknown-text import classification. Deliberately separate from chat: the
// server owns the prompt and accepts only bounded file metadata + a sample.
app.route("/api/v1/import", importClassifyRoutes)
app.route("/api/v1/import", importSandboxRoutes)
// AQU-2302: a recordings folder's naming, worked out once by the assistant from
// a sample of file names, applied and checked in the browser, kept per org.
app.route("/api/v1/import", importRecordingNamesRoutes)
// Translation agent (SSE) — one-tool SQL agent, staged-write proposals.
// Same auth + AI-guard path as chat; see routes/agent.ts and the 2026-06-12
// translation-agent design/implementation-plan specs.
app.route("/api/v1/ai/agent", agentRoutes)
// AQU-1186: server-to-server drafting for the external Agent API's DraftCells
// command. Shared-secret only (sync-worker → here); returns drafts, never writes.
app.route("/api/v1/ai/agent", aiDraftInternalRoutes)
// AQU-1282: server-to-server L1 brief-summary render for the external Agent
// API's RegenerateBriefSummary / SetBrief auto-render. Shared-secret only.
app.route("/api/v1/ai/agent", aiBriefInternalRoutes)
// AQU-1762: server-to-server knowledge-base upload / list for the external Agent
// API's /api/v1/external/projects/:projectId/knowledge routes. Shared-secret
// only (sync-worker → here); runs the same uploader, extraction and indexing the
// in-app route does (routes/knowledge-internal.ts).
app.route("/api/v2/internal", knowledgeInternalRoutes)

// The connector's invite by email (AQU-2966). Same shared-secret pattern.
app.route("/api/v2/internal", projectInvitesInternalRoutes)
// AQU-1386: seam classification for meaning-unit drafting. Session-authed;
// batches a window of cell boundaries into one Jev decision call and falls back
// to punctuation whenever the model is unavailable or unconfident.
app.route("/api/v1/ai/seams", aiSeamsRoutes)
// AQU-657: document-understanding tags over AQU-1387's passage spine. Same
// session auth, same Jev batching and same heuristic fallback as the seam
// route; answers who is in a passage, whether it opens a scene, whether it is
// speech, and which passages it leans on.
app.route("/api/v1/ai/passage-tags", aiPassageTagsRoutes)
// Smart edits: suggestions distilled from the project's own human edits
// (memory → Jev verify). Same session auth and per-user window as the seam
// route; never fails its caller.
app.route("/api/v1/ai/smart-edits", aiSmartEditsRoutes)
app.route("/api/v1/ai/transcript-cleanup", aiTranscriptCleanupRoutes)
// Harmonizer: cross-cell checks by SFL metafunction (quotation continuity
// first). One batched Jev call per passage; never fails its caller.
app.route("/api/v1/ai/harmonize", aiHarmonizeRoutes)
// Bible Aquifer reference proxy (bibletranslation.org) — read-only search/page
// + gated publish. See docs/superpowers/specs/2026-06-13-aquifer-integration-design.md.
app.route("/api/v1/aquifer", aquiferRoutes)
app.route("/api/v2/parse-document", parseDocumentRoutes)

// Usage stats (read-only): per-user Preferences page + per-org Overview dashboard.
// /api/v1/usage/me (JWT-authed), /api/v1/usage/org/:orgId (maintainer-gated).
app.route("/api/v1/usage", usageRoutes)

// Test-only reset endpoint (WRANGLER_LOCAL only — see routes/test-reset.ts).
app.route("/__test__", testResetRoutes)
// Dev-only seed + login bypass (WRANGLER_LOCAL only — see routes/dev-seed.ts).
app.route("/__dev__", devSeedRoutes)
// Curated marketing/demo seed + login (WRANGLER_LOCAL only — see routes/marketing-seed.ts).
app.route("/__marketing__", marketingSeedRoutes)

app.notFound((c) => c.json({ error: "Not found" }, 404))

app.onError((err, c) => {
  if (err.message === "rate_limited") return c.json({error:err.message},429)
  if (["settings_verification_required","fresh_verification_required"].includes(err.message)) return c.json({error:err.message},403)
  console.error("Unhandled error in auth-worker:", err)
  return c.json({ error: "Internal server error" }, 500)
})

// Postgres (Neon) is the only datastore. Serve AQUILLA_PG via the Postgres
// shim. The shim + its connection are created PER REQUEST and injected via a
// fresh env COPY ({ ...env, AQUILLA_PG: shim }) — never by mutating the shared
// isolate-wide `env`. Mutating it (the old middleware) let concurrent requests
// clobber each other's DB handle, causing "Cannot perform I/O on behalf of a
// different request" 500s under the assignments fan-out. Mirrors sync-worker.
//
// We wrap app.fetch (rather than exporting a separate object) so `export
// default app` and tests' `app.request(path, init, env)` keep working — Hono's
// app.request() routes through app.fetch.
//
// Pass-through (skip shim creation) when the datastore is already present as
// env.AQUILLA_PG: the re-entrant prefix-strip re-dispatch carries the shim with
// HYPERDRIVE dropped, and tests inject a PGlite handle the same way. A genuine
// first entry has neither — and then HYPERDRIVE is required, because the D1→Neon
// cutover removed D1 as a datastore (a missing binding is a config error, not a
// silent fallback to an empty local D1).
const baseFetch = app.fetch.bind(app)
app.fetch = (async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
  const environmentError = deploymentEnvironmentError(request.url, env ?? {})
  if (environmentError) {
    console.error("Refusing request with cross-environment identity bindings", {
      environmentError,
    })
    return new Response(
      "Worker deployment configuration does not match this API environment",
      { status: 503, headers: CORS_HEADERS },
    )
  }

  // Every entry gets its own read memo (lib/request-memo.ts) on a fresh env
  // copy — tests pass one shared env across many requests, so the memo must
  // never be attached to the shared object. Prototype-chained (not spread) so
  // test envs built with Object.create(env) keep their inherited bindings.
  if (env?.AQUILLA_PG) {
    const memoEnv = Object.assign(Object.create(env) as Env, { requestMemo: createRequestMemo() })
    return baseFetch(request, memoEnv, ctx)
  }
  if (!env?.HYPERDRIVE) {
    return new Response(
      "HYPERDRIVE not bound — Postgres is required (D1 has been removed as a datastore)",
      { status: 500 },
    )
  }
  const shim = makePostgres(env.HYPERDRIVE.connectionString)
  // AQU-1352 P1: resolveProjectRoleShared (internal AI routes) reads the mode off this handle.
  setAccessGrantsMode(shim as unknown as AquillaDb, env.ACCESS_GRANTS_RESOLVER)
  // Drop HYPERDRIVE so the prefix-strip middleware's re-entrant app.fetch reuses
  // this shim (via reqEnv.AQUILLA_PG) instead of opening a second connection.
  // PG_CONNECTION_STRING: streaming routes (routes/agent.ts) must open their
  // own connection — the request-scoped shim below is closed as soon as the
  // Response returns, which is BEFORE an SSE stream body finishes.
  const reqEnv = {
    ...env,
    AQUILLA_PG: shim as unknown as AquillaDb,
    // Drop recipients that bounced for good (db/shared/email-suppressions.ts).
    EMAIL: withEmailSuppressions(env.EMAIL, shim as unknown as AquillaDb),
    HYPERDRIVE: undefined,
    PG_CONNECTION_STRING: env.HYPERDRIVE.connectionString,
    requestMemo: createRequestMemo(),
  }
  try {
    return await baseFetch(request, reqEnv, ctx)
  } finally {
    ctx.waitUntil(shim.close())
  }
}) as typeof app.fetch

// Cron (wrangler.toml [triggers], every 5 minutes). Three independent pieces
// of work, each isolated so one failing cannot take the others down:
//   1. flush Monday and Airtable links whose push was debounced (dirty_at set),
//      oldest first, capped at 20 per run;
//   2. sweep stranded contextual runs (dead driver / parked with spans left);
//   3. the v3 react watcher — projects with agentMode.react on react to human
//      expert input that landed in the event log.
// The scheduled entrypoint doesn't pass through the fetch wrapper above, so it
// builds its own request-scoped Postgres shim the same way.
const scheduled = async (
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
): Promise<void> => {
  env = await withStoreSecrets(env)
  const environmentError = scheduledDeploymentEnvironmentError(env)
  if (environmentError) {
    console.error("Refusing scheduled work with cross-environment identity bindings", {
      environmentError,
    })
    return
  }

  let runEnv = env
  let shim: ReturnType<typeof makePostgres> | null = null
  if (!env.AQUILLA_PG) {
    if (!env.HYPERDRIVE) {
      console.error("[monday cron] HYPERDRIVE not bound — skipping flush")
      return
    }
    shim = makePostgres(env.HYPERDRIVE.connectionString)
    runEnv = { ...env, AQUILLA_PG: shim as unknown as AquillaDb, HYPERDRIVE: undefined }
  }
  runEnv = { ...runEnv, EMAIL: withEmailSuppressions(runEnv.EMAIL, runEnv.AQUILLA_PG) }
  // Adopted contextual runs keep driving after this handler returns, on the
  // SAME connection (selfTickLoop only opens its own when PG_CONNECTION_STRING
  // is configured). The close below must wait for them.
  let sweepDone: Promise<void> = Promise.resolve()
  try {
    // The retention recap crons (weekly Monday / monthly 1st) share this
    // handler; they do their one job and return without the 5-minute chores.
    const recap = await sendScheduledRetentionReport(runEnv, controller.cron, new Date())
    if (recap !== "not-a-recap-cron") {
      console.log(`[retention cron] ${controller.cron}: ${recap}`)
      return
    }
    // A failure listing integration links must not prevent the independent
    // cleanup, token reminder and automation jobs on the same schedule.
    try {
      const flushed = await flushDirtyLinks(runEnv, 20)
      if (flushed > 0) console.log(`[monday cron] flushed ${flushed} dirty link(s)`)
    } catch {
      console.error("[integrations] queue flush failed, retrying next tick")
    }
    // revoked_tokens hygiene lives here now, off the request path (it used to
    // be a random 2%-of-logouts DELETE). Non-throwing.
    await pruneExpiredRevokedTokens(runEnv.AQUILLA_PG)
    // AQU-1843: rate-limit hygiene for both backing tables, off the request
    // path for the same reason as revoked_tokens above. The counters table is
    // written by auth-worker AND sync-worker, but they share one database, so
    // this one cron covers both. Non-throwing.
    await pruneRateLimitCounters(runEnv.AQUILLA_PG)
    await pruneAuthRateLimitEvents(runEnv.AQUILLA_PG)
    await pruneSocialLoginFlows(runEnv.AQUILLA_PG)
    // Copy permanent bounces from Cloudflare's send log so we stop mailing
    // those addresses (db/shared/email-suppressions.ts). Must never take the
    // cron down with it.
    try {
      const imported = await importEmailSuppressions(runEnv, new Date())
      if (imported.status === "ok" && imported.recorded > 0) {
        console.log(`[email-suppressions] recorded ${imported.recorded} permanent failure(s)`)
      }
    } catch (err) {
      console.warn("[email-suppressions] import failed (non-fatal):", err)
    }
    try {
      await sendTokenExpiryReminders(runEnv)
    } catch {
      console.warn("[token-reminders] sweep failed, retrying next tick")
    }
    // Autopilot prompt/reply traces expire after 30 days. Non-throwing.
    await pruneExpiredTraces(runEnv.AQUILLA_PG)
    // AQU-1845 — abandoned wave checkpoints. The driver clears its own after
    // every completed wave, so rows reaching this age belong to a driver that
    // died and never came back. Must never take the cron down with it.
    try {
      await sweepContextualRunSteps(runEnv.AQUILLA_PG)
    } catch (err) {
      console.warn("[contextual cron] checkpoint sweep failed (non-fatal):", err)
    }
    // Contextual autopilot: restart runs whose driver died and wake runs that
    // parked with spans still queued, so long files finish unattended. Failing
    // here must never take the Monday flush down with it.
    try {
      const sweep = await sweepStrandedContextualRuns(runEnv)
      sweepDone = sweep.done
      if (sweep.adopted > 0) {
        console.log(`[contextual cron] resumed ${sweep.adopted} stranded run(s)`)
        ctx.waitUntil(sweep.done)
      }
    } catch (err) {
      console.error("[contextual cron] sweep failed:", err)
    }
    // React watcher (v3): projects with agentMode.react on respond to human
    // expert input landing in the event log. Same contract as the sweep above
    // — bounded, best-effort, and NEVER allowed to fail the cron; its driver
    // promise joins sweepDone so the shared connection outlives the runs it
    // starts.
    try {
      const react = await runReactSweep(runEnv, { startRun: startReactionRun, wakeRun: wakeReactionRun })
      const previous = sweepDone
      sweepDone = Promise.allSettled([previous, react.done]).then(() => {})
      if (react.reactions.length > 0) {
        console.log(`[react cron] started ${react.reactions.length} reaction run(s)`)
        ctx.waitUntil(react.done)
      }
    } catch (err) {
      console.error("[react cron] sweep failed:", err)
    }
  } finally {
    if (shim) ctx.waitUntil(sweepDone.then(() => shim!.close()))
  }
}

// AQU-1845 — the per-run Autopilot driver. A Durable Object class must be a
// named export of the Worker's entrypoint module for the runtime to find it;
// the binding and migration live in wrangler.toml.
export { ContextualRunDriver } from "./contextual-run-do"

// AQU-2051 — the per-document knowledge-base indexing driver. Same rule: a
// Durable Object class must be a named export of the entrypoint module.
export { KnowledgeIndexDriver } from "./knowledge-index-do"

// Keep `export default app` semantics (tests call app.request) while giving
// the Workers runtime a `scheduled` handler on the same default export.
export default Object.assign(app, { scheduled })
