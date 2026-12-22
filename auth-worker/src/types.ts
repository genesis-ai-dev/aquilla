// Shared types for the aquilla-identity worker.
// Browser integration tests import Env without the worker's ambient globals.
import type { DurableObjectNamespace, Hyperdrive, KVNamespace, R2Bucket } from "@cloudflare/workers-types"
import type { AquillaDb } from "../../db/shim/postgres"
import type { RequestMemo } from "./lib/request-memo"
//
// A single Postgres database (Neon) owns everything codex-web touches —
// identity, orgs, projects, members, invites, plus the file/cell projections
// the sync worker writes. Schema lives in `db/postgres/schema.sql`.

/**
 * Minimal surface of the Cloudflare Email Service `send_email` binding
 * (public beta 2026-04). The pinned @cloudflare/workers-types predates
 * Email Service — its legacy `SendEmail` type only accepts an
 * `EmailMessage` — so just the object-form `send()` we call is typed here.
 */
export interface EmailService {
  send(message: {
    from: string
    to: string[]
    subject: string
    html?: string
    text?: string
    /** Where replies go. Our `from` is an unmonitored `noreply@`, so set this
     *  to a routed inbox (support@…) or a reply lands nowhere. Workers-binding
     *  field is camelCase `replyTo` (REST is `reply_to`). */
    replyTo?: string
    /** Files sent with the message. The whole message may not pass 5 MiB. */
    attachments?: {
      content: string | ArrayBuffer | ArrayBufferView
      filename: string
      type: string
      disposition: "attachment" | "inline"
    }[]
  }): Promise<{ messageId: string }>
}

export interface Env {
  /** The Postgres (Neon) handle, served by the shim in db/shim/postgres.ts.
   *  Injected per-request in index.ts from HYPERDRIVE; the sync worker uses the
   *  same database. NOT a binding itself. */
  AQUILLA_PG: AquillaDb

  /** Per-request read memo, attached by index.ts's fetch wrapper. Absent on
   *  direct service calls (unit tests, cron). See lib/request-memo.ts. */
  requestMemo?: RequestMemo

  /** Postgres (Neon) via Hyperdrive — the sole datastore. index.ts builds
   *  AQUILLA_PG from this; required (the worker fails fast when absent). */
  HYPERDRIVE?: Hyperdrive
  DEPLOYMENT_WORKER_NAME?: string
  CF_VERSION_METADATA?: {
    id: string
    tag: string
    timestamp: string
  }

  // Frontier JWT signing. Rotated for the clean break — tokens minted by
  // the legacy frontier-server no longer verify here.
  SECRET_KEY: string
  ALGORITHM: string
  ACCESS_TOKEN_EXPIRE_MINUTES: string

  /** [Pen test] Auth & session mgmt (2026-09-14): absolute cap, in days, on a
   *  session's total age (from `sst`/original login), independent of how many
   *  times it's been refreshed past its half-life. Defaults to 90 — see
   *  middleware/auth.ts's `resolveSession`. */
  MAX_SESSION_AGE_DAYS?: string

  // Sync-token signing, and — until ADMIN_SECRET is provisioned on both
  // workers — admin auth to aquilla-sync-worker. Shared between identity and
  // the sync worker.
  SYNC_SECRET_KEY?: string

  /** Dedicated bearer for aquilla-sync-worker's /admin/* routes. Must match
   *  the sync worker's own ADMIN_SECRET; provision both together (OPS-2). */
  ADMIN_SECRET?: string

  /** aquilla-sync-worker base URL for archive / file-delete notifications. */
  SYNC_WORKER_URL?: string

  /** Service binding to aquilla-sync-worker (wrangler.toml [[env.<env>.services]]).
   *  Same-zone global fetch to SYNC_WORKER_URL is answered by the zone origin,
   *  not the Worker (AQU-2216), so in-app agent staging must go through this
   *  binding when it is present. Unset in local dev, which uses SYNC_WORKER_URL. */
  SYNC_WORKER?: { fetch: (input: string, init?: RequestInit) => Promise<Response> }

  /** PostHog project token (phc_…) — when set, 4xx/5xx responses are shipped
   *  to PostHog Logs (see posthog-logs.ts). Unset locally/e2e. */
  POSTHOG_KEY?: string
  /** PostHog ingest host. Defaults to https://eu.i.posthog.com (AQU-854). */
  POSTHOG_HOST?: string

  /** Cloudflare Email Service `send_email` binding — password reset and
   *  project invites. Declared only in deployed env blocks (wrangler.toml);
   *  absent in local/e2e profiles, where invites no-op and password reset
   *  fails the same way it did without a Resend key. */
  EMAIL?: EmailService
  EMAIL_FROM?: string
  /** Reply-To for transactional mail. Because EMAIL_FROM is an unmonitored
   *  `noreply@`, replies are pointed here instead. Defaults to
   *  `support@aquilla.app`; that address must be routed to a human in
   *  Cloudflare Email Routing for "a real person reads it" to be true. */
  EMAIL_REPLY_TO?: string
  /** Account whose Cloudflare Email Sending log the cron reads for bounces
   *  (lib/email-suppression-import.ts). A plain var. */
  EMAIL_SENDING_ACCOUNT_ID?: string
  /** SECRET: Cloudflare API token with Account Analytics: Read on
   *  EMAIL_SENDING_ACCOUNT_ID. Unset = the bounce import is skipped. */
  CF_EMAIL_LOG_API_TOKEN?: string
  /** Team inbox for public contact-form submissions (marketing "book a call"
   *  form). Must be a routed/verified destination in Cloudflare Email Routing.
   *  Defaults to joel@frontierrnd.com (routes/contact.ts). */
  CONTACT_EMAIL?: string
  /** Self-serve newsletter signup (services/resend-audience.ts). Both are
   *  Worker SECRETS on Joel's SEPARATE Resend account — never reuse the
   *  transactional RESEND_API_KEY. When either is absent the signup route
   *  degrades to request-mode (notification email only, manual add). */
  NEWSLETTER_RESEND_API_KEY?: string
  /** ID of the "Frontier R&D Newsletter" segment in that Resend account. */
  NEWSLETTER_RESEND_SEGMENT_ID?: string
  BASE_URL?: string
  /** Optional: public help site read by the docs tool's help topic. Unset = https://help.aquilla.app. */
  HELP_SITE_URL?: string

  /** Public invite link to the community (Discord). When set, the welcome
   *  email includes a "join the community" CTA; when absent the email simply
   *  omits it (no dead link). Plain config var, not a secret. */
  DISCORD_INVITE_URL?: string
  /** Webhook URL of the private channel that receives in-app feedback
   *  (services/discord-feedback.ts). Worker SECRET: anyone holding it can post
   *  to the channel. When absent the route still accepts the report and answers
   *  `delivered: false` (local/e2e). */
  DISCORD_FEEDBACK_WEBHOOK_URL?: string

  ENVIRONMENT?: string
  /**
   * AQU-730 read wall. Exact "1" or "true" hides ungranted target lanes from
   * members below Maintainer. Set on deployed dev and prod after the lane
   * backfill's grant phase. Local and e2e leave it unset.
   */
  LANE_READ_WALL?: string

  // ── One-way frontier-db-v2 identity bridge (AQU-713) ──────────────────
  /** Fail-closed rollout flag. Only the exact string "true" enables legacy
   * lookup for identities absent from Neon. */
  LEGACY_USER_MIGRATION_ENABLED?: string

  /** AQU-2686: switch for PIN access links (routes/access-links.ts). Only the
   * exact string "true" turns them on; unset or anything else answers every
   * access-link route with a 404 before it reads the request or the DB. */
  ACCESS_LINKS_ENABLED?: string
  /** Cloudflare D1 HTTP API coordinates. The token must have D1 Read only. */
  FRONTIER_D1_ACCOUNT_ID?: string
  FRONTIER_D1_DATABASE_ID?: string
  FRONTIER_D1_API_TOKEN?: string
  /** Dev/e2e only: override Cloudflare's D1 REST API base with a local mock. */
  FRONTIER_D1_API_BASE_URL?: string
  /** Trusted GitLab administrator credential used only to reconstruct access. */
  GITLAB_URL?: string
  GITLAB_ADMIN_TOKEN?: string

  /**
   * Comma-separated allowlist of ACCOUNT EMAILS granted platform-operator
   * (site-wide admin) access — see middleware/platform-admin.ts and
   * routes/admin.ts. Identity is by email; usernames don't matter. This is a
   * SEPARATE axis from the org-scoped role ladder (ROLE below): a platform admin
   * can read across every org/user, which the 100–700 levels never confer. Kept
   * in deploy config rather than a DB column so god-mode can't be granted by a
   * stray SQL write; empty/unset means no platform admins exist. Emails are
   * trimmed + lowercased for matching.
   */
  ADMIN_EMAILS?: string
  /** AQU-1352 P1: project-role resolver selector — "off" (default when unset:
   *  today's per-table queries), "shadow" (today's answer + access_grants
   *  parity log), "on" (access_grants view answers). See db/shared/project-roles.ts. */
  ACCESS_GRANTS_RESOLVER?: string

  /**
   * Step-up "sudo" switch (middleware/platform-admin.ts). When "true", the
   * `/api/v2/admin/*` console additionally requires a fresh emailed 6-digit code
   * (→ a ~6h elevated session) before any data/config route. Bypassed under
   * WRANGLER_LOCAL=1 (local dev-stack / e2e). Independent of WHO is an admin
   * (ADMIN_EMAILS) — that's always enforced; this only governs the extra step-up.
   * Set it "true" in production/staging.
   */
  ADMIN_REQUIRE_ELEVATION?: string
  /** Dedicated random encryption secret for admin TOTP seeds; distinct per deployment. */
  ADMIN_TOTP_KEY?: string
  /** Minutes a step-up code is valid for entry. Default: 10. */
  ELEVATION_TTL_MINUTES?: string
  /** Hours an elevated admin session lasts after a successful verify. Default: 6. */
  ELEVATION_SESSION_HOURS?: string

  // Chat-completion proxy (folded in from the former aquilla-chat-worker
  // on 2026-05-26 — see routes/chat.ts).
  OPENROUTER_API_KEY?: string
  DEFAULT_LLM_MODEL?: string
  /** Fallback model for the translation agent (routes/agent.ts) when
   *  platform_settings.agentModel is unset. Default: openai/gpt-5.6-luna. */
  AGENT_MODEL_DEFAULT?: string
  /** Fallback model for the agent's server-side `draft` tool when
   *  platform_settings.agentDraftModel is unset. Default: the agent model. */
  AGENT_DRAFT_MODEL_DEFAULT?: string
  /** Dev/e2e only: override the OpenRouter API base (e.g. the scripted mock
   *  in scripts/mock-openrouter.ts). Never set in prod. */
  OPENROUTER_BASE_URL?: string
  /** Aquilla Tools builder (prototype). A dedicated OpenRouter key/base for
   *  build_tool calls, so builder spend is separable from chat/agent spend.
   *  When the key is unset the builder falls back to OPENROUTER_API_KEY /
   *  OPENROUTER_BASE_URL. TOOLS_BUILDER_MODEL overrides the builder model. */
  TOOLS_BUILDER_API_KEY?: string
  TOOLS_BUILDER_BASE_URL?: string
  TOOLS_BUILDER_MODEL?: string
  /** Smart Extensions read:web (aquilla.web.fetch): optional deployment-wide
   *  allowlist of domains (comma-separated, manifest.web syntax). Unset = any
   *  domain a user approves for an extension. */
  TOOLS_WEB_ALLOWED_DOMAINS?: string
  /** Omnilingual ASR Modal app base URL (infra/modal/omni_asr.py),
   *  e.g. https://<workspace>--omnilingual-asr-web.modal.run. Unset = hosted
   *  transcription for non-Whisper languages answers 503. */
  OMNI_ASR_MODAL_URL?: string
  /** Self-hosted Omnilingual ASR base URL (infra/selfhost), tried before
   *  Modal; Modal takes over on a network error, timeout or 5xx. */
  OMNI_ASR_PRIMARY_URL?: string
  /** Secret: shared with the Modal app's `aquilla-omni-asr` secret, sent as
   *  X-Omni-Secret. `wrangler secret put OMNI_SHARED_SECRET`. */
  OMNI_SHARED_SECRET?: string
  /** Multiplier on metered GPU cost for idle/cold-start time. Default 1.5. */
  OMNI_ASR_AMORTIZATION?: string
  /** Kill switch for Jev react decisions (lib/jev/decide.ts): "off" makes the
   *  react loop use its fixed rules without calling Jev. Unset = on. */
  JEV_REACT?: string
  /** AQU-1690 kill switch for autopilot's Bible-data Jev questions
   *  (lib/contextual/judge-expectations.ts): "off" leaves every question the
   *  code cannot settle unanswered. Unset = on. */
  JEV_BIBLE_QA?: string
  /** Kill switch for smart edits (routes/ai-smart-edits.ts): "off" answers
   *  every suggest request with no suggestions. Unset = on. */
  SMART_EDITS?: string
  /** Kill switch for the harmonizer (routes/ai-harmonize.ts): "off" answers
   *  every passage request with no suggestions. Unset = on. */
  HARMONIZER?: string
  /** Contextual pipeline (routes/contextual.ts) fast-tier model override.
   *  Default: openai/gpt-5.6-luna. */
  CONTEXTUAL_FAST_MODEL?: string
  /** Contextual pipeline deep-tier (verifier) model override. Default: the
   *  resolved draft (mid) model. */
  CONTEXTUAL_DEEP_MODEL?: string
  /** Injected by index.ts (never configured): raw Postgres connection string
   *  so streaming routes can open a connection that outlives the Response. */
  PG_CONNECTION_STRING?: string

  // Google login: optional, disabled until all four values are configured.
  GOOGLE_LOGIN_CLIENT_ID?: string
  GOOGLE_LOGIN_CLIENT_SECRET?: string
  GOOGLE_LOGIN_REDIRECT_URI?: string
  /** Exact SPA origins permitted to receive OAuth handoffs, comma separated. */
  GOOGLE_LOGIN_APP_ORIGINS?: string

  // ── Monday.com integration (routes/monday.ts, lib/monday/*) ──────────────
  /** Monday OAuth app client id (plain var, [vars] in wrangler.toml). */
  MONDAY_CLIENT_ID?: string
  /** Monday OAuth client secret (secret: `wrangler secret put` / .dev.vars). */
  MONDAY_CLIENT_SECRET?: string
  /** Monday app Signing Secret — verifies webhook JWTs (secret). */
  MONDAY_SIGNING_SECRET?: string
  /**
   * AQU-1775: optional secret the Monday token encryption key is derived from
   * instead of SECRET_KEY (lib/monday/crypto.ts mondayTokenKeyMaterial). Set
   * on the dev worker only, so a production token copied to dev is unreadable
   * there whatever the environment gate decides; unset keeps the SECRET_KEY
   * derivation (production, local, e2e). Setting or rotating it makes every
   * token encrypted before it unreadable — the org reconnects.
   */
  MONDAY_TOKEN_KEY?: string
  /**
   * LangQuest API base for project links (lib/langquest/client.ts). Unset ⇒
   * https://next.langquest.org/api/v1; point a preview at
   * https://next-preview.langquest.org/api/v1.
   */
  LANGQUEST_API_BASE?: string
  /** Monday app id (plain var; informational/config). */
  MONDAY_APP_ID?: string
  /** Monday app slug (plain var; informational/config). */
  MONDAY_APP_SLUG?: string
  /** OAuth redirect URI — must EXACTLY match the redirect URL registered in
   *  the Monday Developer Center (the SPA's /oauth/callback route; the SPA
   *  forwards code+state to the worker). Default: https://aquilla.app/oauth/callback. */
  MONDAY_REDIRECT_URI?: string

  // ── Airtable integration (routes/airtable.ts, lib/airtable/*) — AQU-804 ──
  /**
   * Base URL of the Airtable Web API, default https://api.airtable.com. Set
   * only to point a local stack at a stand-in Airtable (an unset value is
   * what every deployment wants). The connection's personal access token
   * lives encrypted in integration_connections, never here.
   */
  AIRTABLE_API_URL?: string
  /** API-facing origin for OAuth redirect + webhook URLs (e.g.
   *  https://api.aquilla.app/identity). Falls back to BASE_URL when unset. */
  BASE_URL_API?: string
  /** OAuth issuer for MCP hosts (ChatGPT plugin, Claude, Codex): this
   *  worker's public base, e.g. https://api.aquilla.app/identity. Must equal
   *  the sync-worker's AUTH_WORKER_URL, which its protected-resource metadata
   *  names as the authorization server. Falls back to the request origin. */
  MCP_OAUTH_ISSUER?: string
  /** Secret: the plain-text token OpenAI's plugin portal issues to verify we
   *  own api.aquilla.app, served at /.well-known/openai-apps-challenge. */
  OPENAI_APPS_CHALLENGE?: string
  /** Local stacks only (honoured with WRANGLER_LOCAL=1): a JSON array of
   *  client metadata documents served instead of fetching their client_id. */
  MCP_OAUTH_PINNED_CLIENTS?: string
  /** Zapier's pre-registered OAuth client (docs/ZAPIER.md). All three unset →
   *  no Zapier client in this environment. The secret is a wrangler secret. */
  ZAPIER_CLIENT_ID?: string
  ZAPIER_CLIENT_SECRET?: string
  /** https://zapier.com/dashboard/auth/oauth/return/App<ID>CLIAPI/ */
  ZAPIER_REDIRECT_URI?: string

  // ── AQU-AGENT harness (routes/agent.ts new tools) ────────────────────────
  /** Base URL of the sandbox worker (aquilla-agent-sandbox). Local dev may
   *  inject http://127.0.0.1:8790 or a configured deployed endpoint. Unset →
   *  run_code/load_artifact/read_sandbox_file return a clear "sandbox
   *  unavailable" tool error (the run still proceeds). */
  AGENT_SANDBOX_URL?: string
  /** Shared bearer secret for the sandbox worker. Secret (never a plain var);
   *  set locally by the dev-stack. Unset → sandbox tools are unavailable. */
  AGENT_SANDBOX_KEY?: string
  /** Per-run OpenRouter cost cap in whole cents. Default 500 (frames.ts). The
   *  run halts gracefully with a budget.exhausted frame at this ceiling. */
  AGENT_RUN_COST_CAP_CENTS?: string
  /** Per-run Autopilot driver (src/contextual-run-do.ts) — AQU-1845. One
   *  object per run; its alarm drives the run's waves and re-arms itself, so a
   *  run outlives the request that started it instead of dying with that
   *  request's `waitUntil` budget and waiting for the 5-minute cron. Optional:
   *  where it is unbound (vitest route suites, an environment deployed before
   *  the DO migration) routes/contextual.ts falls back to the in-request loop. */
  CONTEXTUAL_RUN_DRIVER?: DurableObjectNamespace
  /** Per-document knowledge-base indexing driver (src/knowledge-index-do.ts) —
   *  AQU-2051. One object per document; its alarm runs the indexing job, so
   *  summarizing a document of any size outlives the upload's ~30 s
   *  `waitUntil` budget instead of being cut off mid-flight (AQU-2050).
   *  Optional: where it is unbound (vitest route suites, an environment
   *  deployed before the DO migration) routes/knowledge.ts falls back to the
   *  in-request `waitUntil` job. */
  KNOWLEDGE_INDEX_DRIVER?: DurableObjectNamespace
  /** Spans a project-wide autopilot start may drive at once. Lower it for a
   *  self-hosted upstream with few slots (see routes/contextual.ts). */
  CONTEXTUAL_MAX_CONCURRENCY?: string
  /** AQU-1847 — aggregate autopilot span width one billing workspace may hold
   *  across ALL its projects. Default 24. The per-project ceiling above
   *  multiplies by project count without this; with it, two heavy projects in
   *  one workspace share capacity instead of adding up. */
  CONTEXTUAL_MAX_ORG_CONCURRENCY?: string
  /** AQU-1847 — aggregate autopilot span width across the whole platform.
   *  Default 96. Set BELOW the provider's real rate limit: autopilot takes a
   *  lease and interactive chat/suggestions do not, so the gap is the headroom
   *  that keeps user-facing calls responsive while autopilot runs hot. */
  CONTEXTUAL_MAX_GLOBAL_CONCURRENCY?: string
  /** Hard cap on autopilot model requests in flight at once. Unset = uncapped.
   *  Set to the upstream's slot count when it has a fixed one; span concurrency
   *  bursts ~3x wider than it looks (verifier fan-out). */
  CONTEXTUAL_MAX_INFLIGHT?: string
  /** "1" enables the per-call cost ledger (lib/cost-meter.ts). Off otherwise —
   *  no table, no writes. See docs/COST-METERING.md. */
  COST_METER?: string
  /** "0" turns off Autopilot prompt/reply traces (lib/contextual/traces.ts).
   *  On by default; rows expire after 30 days. */
  CONTEXTUAL_TRACES?: string
  /** "1" includes prompt/reply text in PostHog $ai_generation events for
   *  Autopilot. Off by default: it sends translators' text to a third party. */
  POSTHOG_LLM_CONTENT?: string
  /** R2 bucket `aquilla-snapshots` (same bucket sync-worker + agent-worker
   *  bind as SNAPSHOTS). The agent-artifacts upload route (routes/agent-artifacts.ts)
   *  writes attached files here so the sandbox's fetch-artifact can read them
   *  back by r2_key. Absent → the upload route returns a clear 503. */
  SNAPSHOTS?: R2Bucket
  /** R2 key prefix, mirroring sync-worker/agent-worker. Unset in every current
   *  env (→ empty prefix), so artifact keys are `artifacts/{projectId}/{id}`. */
  R2_KEY_PREFIX?: string
  /** AQU-2469: the dev access list (services/dev-access.ts). KV, one key per
   *  lower-cased email. Bound on the development Worker only; absent there
   *  means nobody but platform admins gets in (fail closed). */
  DEV_ACCESS_LIST?: KVNamespace

  // AI budget + allowlist controls (AQU-265).
  // AI_ALLOWED_MODELS: comma-separated list of permitted OpenRouter model IDs.
  //   Unset → uses the hardcoded default list in lib/ai-budget.ts.
  AI_ALLOWED_MODELS?: string
  // AI_USER_DAILY_REQUEST_LIMIT: max requests per user per UTC day. Default: 500.
  AI_USER_DAILY_REQUEST_LIMIT?: string
  // AI_GLOBAL_DAILY_REQUEST_LIMIT: aggregate daily ceiling across all users. Default: 5000.
  AI_GLOBAL_DAILY_REQUEST_LIMIT?: string
  // AI_BUDGET_ENFORCE: set to "true" to enforce limits with 429s.
  //   Default (unset / "false"): LOG-ONLY mode — over-budget requests are logged
  //   but allowed through. Flip to "true" after sizing thresholds.
  AI_BUDGET_ENFORCE?: string
  // AI_DAILY_SPEND_CEILING_USD: platform-wide daily spend ceiling in US dollars,
  //   checked before every paid AI call (db/shared/ai-spend-ceiling.ts, AQU-1869).
  //   Unlike the controls above this is NOT behind an enforce flag — it is the
  //   floor that keeps the shared vendor keys solvent. Unset → $500/day. "0"
  //   blocks all paid AI; "off"/"none"/"unlimited" switches the ceiling off.
  AI_DAILY_SPEND_CEILING_USD?: string

  // ── Bible Aquifer reference data (bibletranslation.org) ──────────────────
  // Server-side proxy + agent integration of our scholarly reference API,
  // gated per-project by project_settings.bibleResourcesEnabled (default off).
  // See docs/superpowers/specs/2026-06-13-aquifer-integration-design.md.
  /** Base origin for the Aquifer API. Default https://bibletranslation.org.
   *  Overridden in dev/e2e to point at scripts/mock-aquifer.ts. */
  AQUIFER_BASE_URL?: string
  /** User-Agent sent to the Aquifer API — the live site 403s generic UAs.
   *  Default: "Aquilla/1.0 (+https://aquilla.app)". */
  AQUIFER_USER_AGENT?: string
  /** AQU-1690: base URL of the Bible Knowledge Pack that autopilot reads
   *  (lib/bkp/pack-loader.ts). Default https://bibletranslation.org/bkp/v1. */
  BKP_BASE?: string

  // ── Org credit accounting (WS-AUTH-CREDITS) ──────────────────────────────
  // Platform-level defaults; per-org overrides live in org_settings.credits.
  // CREDIT_MARKUP: base markup multiplier for llm/tts rails. Default: 4.
  CREDIT_MARKUP?: string
  // CREDIT_AGENT_MARKUP: markup multiplier for the agent rail. Default: 5.
  CREDIT_AGENT_MARKUP?: string
  // CREDIT_DAILY_CAP: org daily cap in credits (all rails). Default: 1000.
  CREDIT_DAILY_CAP?: string
  // CREDIT_WEEKLY_CAP: org rolling-7-day cap in credits (all rails). Default: 5000.
  CREDIT_WEEKLY_CAP?: string
  // CREDIT_AGENT_DAILY_CAP: agent-rail daily sub-cap in credits. Default: 600.
  CREDIT_AGENT_DAILY_CAP?: string
  // CREDIT_AGENT_WEEKLY_CAP: agent-rail rolling-7-day sub-cap. Default: 3000.
  CREDIT_AGENT_WEEKLY_CAP?: string
  // CREDIT_ENFORCE: set to "true" to enforce caps with 429s. Default: false.
  CREDIT_ENFORCE?: string

  // ── Stripe Field Plan billing ──────────────────────────────────────────
  // Secret: `wrangler secret put STRIPE_SECRET_KEY` / auth-worker/.dev.vars.
  // Never commit the secret. Publishable key + price ids are plain vars.
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  STRIPE_PUBLISHABLE_KEY?: string
  /** Recurring $500 / 4-week Field Plan price id (price_…). */
  BILLING_CHECKOUT_ENABLED?: string
  /** Weekly allowance metering, loopback request + provider only (see usage-mode.ts). */
  BILLING_CHAT_USAGE_REHEARSAL?: string
  /** Weekly allowance metering for any provider; retires legacy guards for metered calls. */
  BILLING_WEEKLY_USAGE_ENFORCE?: string
  /** off | shadow | enforce — the one meter switch (db/shared/ai-entitlement.ts).
   *  When set it wins over the two flags above (lib/billing/paid-call.ts). */
  BILLING_METER_MODE?: string
  /** Sandbox billing opt-in: loopback locally, or the allowlisted hosts below
   *  on a development deployment. Test-mode key required either way. */
  BILLING_WORKSPACE_CHECKOUT_REHEARSAL?: string
  /** Live new-plan sales switch; turning it off preserves paid webhooks/portal. */
  BILLING_WORKSPACE_CHECKOUT_ENABLED?: string
  /** Production API and app host allowlist. Live keys never run locally. */
  BILLING_LIVE_HOSTS?: string
  /** Comma-separated API and app hosts allowed to run sandbox billing when
   *  ENVIRONMENT=development (e.g. api.dev.aquilla.app,dev.aquilla.app). */
  BILLING_SANDBOX_HOSTS?: string
  /** Approved environment-specific catalog JSON. Amounts are fetched from Stripe. */
  STRIPE_PRICE_CATALOG?: string
  /** Explicit sandbox portal configurations; validated scope-specific management. */
  STRIPE_PORTAL_PERSONAL_CONFIGURATION?: string
  STRIPE_PORTAL_TEAM_CONFIGURATION?: string
  STRIPE_PRICE_FIELD_MONTHLY?: string
  STRIPE_PRICE_FIELD_ANNUAL?: string
  STRIPE_PRICE_FIELD?: string
  /** One-time $200 / 100k-word add-on price id (price_…). */
  STRIPE_PRICE_ADDON?: string

  /**
   * When set to "1", exposes `/__test__/reset` and skips authentication on
   * sensitive routes that the E2E harness needs to seed. NEVER set in
   * production — gated explicitly so an accidental config flip doesn't
   * expose admin routes.
   */
  WRANGLER_LOCAL?: string
}

export type Variables = {
  user: AuthUser
  /** The verified JWT payload for the current request, set by authMiddleware
   *  so routes (e.g. POST /auth/logout) can read `jti`/`exp` without
   *  re-verifying the token. */
  tokenPayload: JWTPayload
  /** Stable identity of the *credential* this request arrived on (not of its
   *  bearer), set by authMiddleware — `jti:<jti>`, or `tok:<sha256>` for
   *  pre-`jti` tokens. Authorization state that must not be shared across a
   *  user's other sessions keys off this: see `requireAdminElevation`
   *  (OPS-35). Same derivation as the isolate session cache, so the two
   *  cannot disagree about what "this session" means. */
  sessionKey: string
}

/**
 * Row shape of the `users` table — the columns this worker types off its
 * `SELECT *` lookups. The live schema is `db/postgres/schema.sql`, which also
 * carries display_name / avatar_url / email_verified_at (read elsewhere, by
 * their own row types). Legacy gitlab_* / stripe_* columns were removed in the
 * clean-break migration (2026-05-13).
 */
export interface UserRow {
  id: number
  username: string
  email: string
  display_name?: string | null
  password_hash: string | null
  preferences: string
  created_at: string
  updated_at: string
  /** Stamped on a successful password-reset; null if never reset. See authMiddleware. */
  session_version?: number
  password_changed_at: string | null
}

/** Hydrated user injected into request context by `authMiddleware`. */
export interface AuthUser {
  id: number
  username: string
  email: string
  display_name?: string | null
  password_hash: string | null
  preferences: Record<string, unknown>
  created_at: string
  updated_at: string
  session_version?: number
  password_changed_at: string | null
}

export interface UserResponse {
  id: number
  username: string
  email: string
  display_name: string | null
  preferences: Record<string, unknown>
}

export interface AuthResponse {
  access_token: string
  token_type: "bearer"
}

export interface JWTPayload {
  /** Username — sub claim. */
  sub: string
  /** Immutable database account ID. Absent only on legacy credentials. */
  uid?: string
  /** Password-reset generation; absent on legacy tokens. */
  sv?: number
  exp: number
  iat: number
  /** Unique token id, checked against revoked_tokens on logout (migration
   *  0073). Optional — tokens minted before this field existed have none
   *  and simply aren't individually revocable. */
  jti?: string
  /** Session start time (seconds): when the user actually logged in, carried
   *  forward unchanged across every sliding refresh (AQU-995) while `iat`
   *  tracks the current token. Optional — tokens minted before this field
   *  existed have none, and refresh falls back to their `iat`. */
  sst?: number
  /** Session family id: minted at login and carried across every sliding
   *  refresh, so logout can revoke the whole refresh chain (not just the one
   *  `jti` presented). Optional — older tokens have none. */
  sid?: string
  [k: string]: unknown
}

/**
 * Sync-token claim shape — must match sync-worker/src/auth.ts.
 * See `docs/SYNC.md` (this repo) for the security model.
 */
export interface SyncTokenClaims {
  userId: number
  username: string
  projectId: string
  fileId: string
  role: number
  /**
   * AQU-346: role-resolution path that produced `role` (RoleResolution.source).
   * `"platform"` marks ADMIN_EMAILS operators — the documented exemption from
   * the sync-worker's live membership re-check on writes (platform access is
   * env-configured, not data-derived, so there is no row to re-check).
   */
  src: RoleResolution["source"]
  /**
   * AQU-553: additive lane/file write restrictions for this user on this
   * project. OMITTED entirely when the user is unscoped (no rows) — an absent
   * claim means "exactly today's behavior." When present, sync-worker authorize
   * gates target-side writes + validate/unvalidate against these scopes.
   */
  scopes?: Array<{ kind: "lane" | "file"; value: string }>
  /** AQU-730: additive per-lane role grants. ABSENT = no grants. `lane` is
   *  `lanes.id`, not a language. Each entry grants that lane at `level`. */
  laneGrants?: Array<{ lane: string; level: number }>
  aud: "sync"
  iat: number
  exp: number
}

/**
 * Resolved project-role with attribution. Per AD-12 (max-wins resolution
 * across direct + group + org + creator paths), `source` is the path that
 * produced the winning role; ties resolve in declaration order
 * (`override` > `group` > `org` > `creator`) so an explicit grant gets
 * attribution credit when it ties with an inherited one. UIs that need to
 * show every contributing path should call the resolver's `breakdown`
 * helper instead of reading `source` alone.
 *
 * `"platform"` is the ADMIN_EMAILS allowlist path (owner-level on every
 * project, see middleware/platform-admin.ts). Lowest tie priority, so a
 * genuine grant keeps attribution when the admin is also a real member.
 */
export interface RoleResolution {
  level: number
  name: string
  source: "override" | "group" | "org" | "creator" | "platform"
}

export interface SyncTokenResponse {
  token: string
  expiresIn: number
  role: RoleResolution
}

/** Row shape of `project_invites`. */
export interface ProjectInviteRow {
  token: string
  project_id: string
  role_level: number
  created_by: number
  created_at: string
  expires_at: string | null
  used_by: number | null
  used_at: string | null
  /** Optional recipient the invite was minted for; null for open links. */
  email: string | null
  /**
   * AQU-528: optional JSON array of lane (target-language) values to
   * auto-grant as kind='lane' project_member_scopes when the link is redeemed.
   * null = unscoped invite (grants access across every lane the role allows).
   */
  scope_lanes: string | null
}

/** Row shape of `project_access_links` (AQU-626: per-user deep link + PIN). */
export interface ProjectAccessLinkRow {
  token: string
  project_id: string
  /** The pre-provisioned account this link + PIN logs into. */
  user_id: number
  /** scrypt hash of the PIN — never the plain PIN. */
  pin_hash: string
  role_level: number
  created_by: number
  created_at: string
  expires_at: string | null
  /** Soft-kill for a leaked link; redemption treats a revoked link as dead. */
  revoked_at: string | null
  failed_attempts: number
  /** Lockout window end; while in the future the link redeems as if dead. */
  locked_until: string | null
  last_used_at: string | null
}

/** Row shape of `project_members`. */
export interface ProjectMemberRow {
  project_id: string
  user_id: number
  role_level: number
  granted_by: number | null
  granted_at: string
}

/** Row shape of `projects` — only the columns we read. */
export interface ProjectRow {
  id: string
  name: string
  org_id: number | null
  created_by: number
  archived_at: string | null
}

/** Numeric ladder; mirrors src/lib/frontier/roles.ts and
 *  sync-worker/src/events/role-policy.ts. */
export const ROLE = {
  VIEWER: 100,
  COMMENTER: 200,
  REVIEWER: 300,
  CONTRIBUTOR: 400,
  PROJECT_LEAD: 500,
  MAINTAINER: 600,
  OWNER: 700,
} as const

/** Hard cap for link-share invites: never grant managerial roles via URL. */
export const LINK_ROLE_CAP = ROLE.CONTRIBUTOR

/** Minimum role required to mint a share-link invite for a project. */
export const INVITE_MIN_ROLE = ROLE.PROJECT_LEAD
