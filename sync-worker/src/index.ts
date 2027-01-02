import { handleMigratePersonalProjectRequest } from "./events/migrate-personal-project-route"
import { handleCheckingRequest } from "./checking/route"
import { handlePublishedRequest } from "./published/route"
// Aquilla sync worker.
//
// AD-1 keeps realtime state transient and project-scoped: ProjectSync owns
// focus locks, presence, and live event fan-out. Durable content state is
// Postgres (Neon) events/projections plus R2 media blobs; this worker no
// longer exposes a CRDT document runtime. Postgres is reached through the
// D1-compatible shim (db/shim/postgres.ts) over Hyperdrive — the D1→Neon
// cutover is complete and D1 is no longer a datastore here.

import { handleAdminRequest } from "./admin"
import { handleDbTimeoutsRequest } from "./db-timeouts-route"
import { handleDbStuckSessionsRequest } from "./db-stuck-sessions-route"
import { handleAudioRequest } from "./audio"
import { handleCellAttachmentRequest } from "./cell-attachments"
import { handleVoiceConvertRequest, handleVoiceReferenceRequest } from "./voice-convert"
import { handleCustomVoiceRequest } from "./custom-voice"
import { handleTtsRequest } from "./tts"
import { handleElevenLabsRequest } from "./elevenlabs"
import { handleDiarizationRequest } from "./diarization"
import { notifyProjectDo } from "./archive-broadcast"
import { handleCorsPreflight, withCors } from "./cors"
import { handleRobotsTxt } from "./robots"
import { handleProjectArchiveRequest } from "./project-archive"
import { handleMemberRemovedRequest, notifyProjectDoMemberRemoved } from "./member-removed"
import {
  handleMemberRoleChangedRequest,
  notifyProjectDoMemberRoleChanged,
} from "./member-role-changed"
import { handleProjectSettingsChangedRequest } from "./project-settings-notify"
import { handleMondayLinkChangedRequest } from "./monday-notify"
import { handleContextualActivityRequest } from "./contextual-activity-notify"
import { handleCellsAuditReadRequest } from "./events/cells-audit-read-route"
import { handleCellHistoryReadRequest } from "./events/cell-history-read-route"
import { handleRemovedCellsReadRequest } from "./events/removed-cells-read-route"
import { handleSourceAudioAccessRequest } from "./events/source-audio-access-route"
import { handleMemberActivityReadRequest } from "./events/member-activity-read-route"
import { handleCellsReadRequest } from "./events/cells-read-route"
import { handleCellConfidenceRequest } from "./events/cell-confidence-route"
import { handleHealthRollupRequest } from "./events/health-rollup-route"
import { handleCellAudioReadRequest } from "./events/cell-audio-read-route"
import { handleTranscriptionExamplesRequest } from "./events/transcription-examples-route"
import { handleCellLinksReadRequest } from "./events/cell-links-read-route"
import { handleCellMorphReadRequest } from "./events/cell-morph-read-route"
import { handleSourceWordAlignmentRequest } from "./events/source-word-alignment-route"
import { handleEventsReadRequest } from "./events/read-route"
import { handleEventsWriteRequest } from "./events/route"
import { handleExternalChangesetsRequest } from "./external/changesets-route"
import { handleSessionChangesetsRequest } from "./external/session-routes"
import { handleExternalArtifactsRequest } from "./external/artifacts-route"
import { handleUploadTicketRequest } from "./external/upload-tickets"
import { handleExternalKnowledgeRequest } from "./external/knowledge-route"
import { handleExternalTranscriptionRequest } from "./external/transcription-route"
import { handleFilesReadRequest } from "./events/files-read-route"
import { handleCellsByRefRequest } from "./events/cells-by-ref-route"
import { handleProgressReadRequest } from "./events/progress-read-route"
import { handlePlanRequest } from "./events/plan-route"
import { handleBulkImportRequest } from "./events/import-route"
import { handleImportReconcileRequest } from "./events/import-reconcile-route"
import { handleBulkMorphImportRequest } from "./events/import-morph-route"
import { handleMigrateIngestRequest } from "./events/migrate-ingest-route"
import { handleMigrateSettingsRequest } from "./events/migrate-settings-route"
import { handleMigrateProjectRequest } from "./events/migrate-project-route"
import { handleMigrateEventIdsRequest } from "./events/migrate-event-ids-route"
import { handleMigrateCellIdsRequest } from "./events/migrate-cell-ids-route"
import { handleMigrateFinalizeRequest } from "./events/migrate-finalize-route"
import { handleMigrateAudioRequest } from "./events/migrate-audio-route"
import { handleMigrateAudioCopyRequest } from "./events/migrate-audio-copy-route"
import { handleMigrateSourceArtifactCopyRequest } from "./events/migrate-source-artifact-copy-route"
import { handleMigrateOrgTeamMapsRequest } from "./events/migrate-org-team-maps-route"
import { handleMigrateGroupsRequest } from "./events/migrate-groups-route"
import { handleMigrateUsersReadRequest } from "./events/migrate-users-read-route"
import { handleMigrateWebhookRequest } from "./events/migrate-webhook-route"
import { handleSourceUploadRequest } from "./events/source-upload-route"
import { handleRevisionsRequest } from "./events/revisions-route"
import { handleDriveLinksRequest } from "./drive/drive-links-route"
import { handleExportSourceRequest } from "./events/export-route"
import { handleOriginalDownloadRequest } from "./events/original-download-route"
import { handleOriginalsBundleRequest } from "./events/originals-bundle-route"
import { handleRebuildProjectionRequest } from "./events/rebuild"
import {
  PROJECTION_SNAPSHOT_CRON,
  runProjectionSnapshotSweep,
} from "./projection-snapshot-cron"
import {
  PROGRESS_SELFHEAL_CRON,
  runProgressSelfHealSweep,
} from "./progress-selfheal-cron"
import { handleRebuildFtsRequest } from "./events/rebuild-fts"
import { handleSearchReadRequest, handleSearchPassagesRequest } from "./events/search-route"
import { handleStaleSourceRequest } from "./events/stale-source-route"
import { handleLinkSyncRequest } from "./events/link-sync-route"
import { handleMergeSiblingRequest } from "./events/merge-sibling-route"
import { handleLinkCursorBatchesRequest } from "./events/link-cursor-batches-route"
import { handleValidatorsReadRequest } from "./events/validators-read-route"
import { handleBranchingSearchRequest } from "./events/branching-search-route"
import { handleBranchingSearchPassagesRequest } from "./events/branching-search-passages-route"
import { handleParallelsRequest } from "./events/parallels-route"
import { handleCommentsReadRequest } from "./events/comments-read-route"
import { handleCellAttachmentsReadRequest } from "./events/cell-attachments-read-route"
import { handleConceptsReadRequest } from "./events/concepts-read-route"
import { handleTermPronunciationRequest } from "./term-pronunciation"
import { handleConceptOccurrencesRequest } from "./events/concept-occurrences-route"
import { handleTerminologyScanRequest } from "./events/terminology-scan-route"
import { handleCellBacktranslationsReadRequest } from "./events/cell-backtranslations-read-route"
import { handleCellGlossesReadRequest } from "./events/cell-glosses-read-route"
import { handleFileMilestonesReadRequest } from "./events/file-milestones-read-route"
import { handleExternalReadRequest } from "./external/read-routes"
import { handleExternalCommentsRequest } from "./external/comments-route"
import { handleExternalMemoryReadRequest } from "./external/memory-read-routes"
import { handleExternalStyleRulesReadRequest } from "./external/style-rules-read-routes"
import { handleExternalExportRequest } from "./external/export-route"
import { handleExternalQualityRequest } from "./external/quality-routes"
import { handleExternalMcpRequest } from "./external/mcp-route"
import { handleMcpProtectedResourceRequest } from "./external/mcp-oauth-metadata"
import { handleExternalDiscoveryRequest } from "./external/discovery-route"
import { handleExternalCommandsDocRequest } from "./external/commands-doc-route"
import { handleExternalSetupTemplateRequest } from "./external/setup-template-route"
import { handleExternalSkillsRequest } from "./external/skills-route"
import { handleExternalHelpRequest } from "./external/help-route"
export { ProjectSync } from "./project-do"
export { DriveFolderPoller } from "./drive/drive-poller-do"
// Inert legacy DO class — kept exported so deploys don't trip the
// "script does not export class 'FileSync'" guard. See file-sync-legacy.ts.
export { FileSync } from "./file-sync-legacy"
import { makePostgres } from "../../db/shim/postgres"
import { withEmailSuppressions } from "../../db/shared/email-suppressions"
import { setAccessGrantsMode } from "../../db/shared/project-roles"
import { trackBackgroundWork } from "./lib/background-work"
import { migrateFenceResponse } from "./lib/migrate-fence"
import { shipLog, shipErrorResponse } from "./posthog-logs"
import { handleSideEffectBatch } from "./side-effects/queue"
import { redactLogPath } from "../../shared/log-path-redaction"
import { deploymentEnvironmentError, unauthenticatedBypassError } from "./environment-guard"
import { devAccessRefusal } from "./external/dev-access"
import { asReadonlyR2, type ReadonlyR2Bucket } from "./lib/readonly-r2"
import { runR2GcSweep, R2_GC_CRON } from "./r2-gc-cron"
import { handleHealthRequest } from "./health-route"
import { withStoreSecrets } from "../../db/shared/secrets-store-overlay"

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Cloudflare namespace augmentation requires this syntax
  namespace Cloudflare {
    interface Env {
      /**
       * Per-project Durable Object holding live coordination state — focus
       * locks + presence + the relay for `event.applied` broadcasts.
       */
      ProjectSync?: DurableObjectNamespace
      /** R2 media/original-import blob bucket. Not used for Y.Doc state. */
      SNAPSHOTS: R2Bucket
      /** Read-only binding to GitLab's LFS object-storage bucket
       *  (codex-attachments-v1-1), used only by /migrate/audio-copy and
       *  /migrate/source-artifact-copy to copy legacy bytes bucket→bucket
       *  without leaving Cloudflare. Absent in envs that don't run the audio
       *  import. Typed as ReadonlyR2Bucket (not R2Bucket) because the R2
       *  binding itself has no read-only mode — `fetch` below wraps the raw
       *  binding with `asReadonlyR2` so put/delete are enforced, not just
       *  documented, against someone else's bucket. */
      LFS_SRC?: ReadonlyR2Bucket
      /** The events + projections store. NOT a D1 binding — it is the
       *  D1-compatible Postgres (Neon) shim, injected per-request at the top of
       *  `fetch` from HYPERDRIVE. Typed as `AquillaDb` only because the ~80
       *  routes speak the D1 `.prepare()/.batch()` API against the shim. */
      AQUILLA_PG?: AquillaDb
      /** AQU-1352 P1: project-role resolver selector — "off" (default when unset:
       *  today's per-table queries), "shadow" (today's answer + access_grants
       *  parity log), "on" (access_grants view answers). See db/shared/project-roles.ts. */
      ACCESS_GRANTS_RESOLVER?: string
      /** Postgres (Neon) via Hyperdrive — the sole datastore. Required: when
       *  absent the worker fails fast (see `fetch`) rather than silently
       *  serving an empty local D1. */
      HYPERDRIVE?: Hyperdrive
      /** Shared HMAC key with identity that mints /sync-token JWTs. */
      SYNC_SECRET_KEY?: string
      /** Shared secret GitLab sends as `X-Gitlab-Token` on webhook deliveries
       *  to `/migrate/webhook/gitlab`. See events/migrate-webhook-route.ts. */
      GITLAB_WEBHOOK_SECRET?: string
      /**
       * OPS-2: dedicated bearer for the operator-only routes (`/admin/files/*`,
       * `DELETE /audio/*`), so ops calls never carry the token-signing key.
       * When unset those routes fall back to SYNC_SECRET_KEY; when set, it is
       * the only value they accept. See `lib/admin-secret.ts`.
       */
      ADMIN_SECRET?: string
      /** Deployment profile used to reject cross-environment custom-domain traffic. */
      ENVIRONMENT?: string
      /** Dev access list (KV, one key per email). Bound on development and
       *  branch previews only; see external/dev-access.ts. */
      DEV_ACCESS_LIST?: KVNamespace
      /** AQU-730. Unset locally and in e2e; dev and prod set it in wrangler. */
      LANE_READ_WALL?: string
      /** "true" turns on public Bible links (src/published/route.ts). Local only for now. */
      PUBLISHED_BIBLES_ENABLED?: string
      /** Base URL of the identity worker in the same deployment environment. */
      AUTH_WORKER_URL?: string
      /** Exact Worker namespace selected by the deployment profile. */
      DEPLOYMENT_WORKER_NAME?: string
      /** Cloudflare version metadata used to reject a version from another namespace. */
      CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string }
      /**
       * Dev escape hatch. "true" disables JWT verification for ProjectSync
       * WS connections. Set to "false" (or omit) in production.
       */
      ALLOW_UNAUTHENTICATED?: string
      /** Optional R2 key prefix for PR/staging isolation. */
      R2_KEY_PREFIX?: string
      /** Voice-forge endpoint (infra/modal/voice_forge.py `web`): the only
       *  speech-to-speech path — library and custom voices (AQU-2291). */
      VOICE_FORGE_URL?: string
      /** Shared secret for the voice-forge endpoint (matches its VOICE_FORGE_TOKEN). */
      VOICE_FORGE_TOKEN?: string
      /**
       * Inworld Portal API key for hosted TTS 2 Flash (AQU-1189).
       * See docs/INWORLD-TTS.md.
       */
      INWORLD_API_KEY?: string
      INWORLD_API_BASE?: string
      INWORLD_TTS_MODEL?: string
      INWORLD_DEFAULT_VOICE?: string
      /** ElevenLabs upstream origin (AQU-2299). Unset → https://api.elevenlabs.io.
       *  ElevenLabs is BYOK: there is no house key — each user's own key arrives
       *  per request in X-ElevenLabs-Key. `pnpm dev` points this at the mock. */
      ELEVENLABS_BASE_URL?: string
      /** Per-user daily TTS audio-seconds cap (default 36000 = 10 h while sizing). */
      TTS_USER_DAILY_SECONDS_LIMIT?: string
      /** "true" → enforce TTS cap with 429; anything else → log-only. */
      TTS_BUDGET_ENFORCE?: string
      /** Optional KV namespace for AD-13 branching-search result cache.
       *  When absent, the route runs the algorithm fresh on every request.
       *  Provision: `wrangler kv:namespace create BRANCHING_SEARCH_KV`. */
      BRANCHING_SEARCH_KV?: KVNamespace
      /** Modal-hosted pyannote diarization endpoint (infra/modal/diarization.py). */
      DIARIZATION_MODAL_URL?: string
      /** Shared secret authenticating both directions worker↔Modal diarization. */
      DIARIZATION_SHARED_SECRET?: string
      /** Public base URL of THIS worker (incl. /sync prefix in prod) so Modal
       *  can reach the diarization audio + callback routes. */
      DIARIZATION_PUBLIC_BASE?: string
      /** Cloudflare Email Service `send_email` binding for outbound transactional
       *  email (comment notifications). Declared only in deployed env blocks
       *  (wrangler.toml); absent locally/e2e where notifications no-op. */
      EMAIL?: import("./notification-email").EmailService
      /** Optional — From address for transactional email. Defaults to noreply@support.aquilla.app. */
      EMAIL_FROM?: string
      /** AQU-1824 — producer binding for the side-effect queue (comment mail
       *  today; Monday nudges, org-settings fan-out and link-notify next).
       *  Declared only in deployed env blocks (wrangler.toml), where the
       *  consumer config also carries max_retries + a dead-letter queue.
       *  Absent locally/e2e, where side effects run inline as before. */
      SIDE_EFFECTS?: Queue<import("./side-effects/types").SideEffectMessage>
      /** Optional — Base URL for deep links in notification emails (e.g. https://aquilla.app). */
      BASE_URL?: string
      /** Optional — public help site read by the get_help tool. Unset = https://help.aquilla.app. */
      HELP_SITE_URL?: string
      /** PostHog project token (phc_…) — when set, 4xx/5xx responses are
       *  shipped to PostHog Logs (see posthog-logs.ts). Unset locally/e2e. */
      POSTHOG_KEY?: string
      /** PostHog ingest host. Defaults to https://eu.i.posthog.com (AQU-854). */
      POSTHOG_HOST?: string
      /** off | shadow | enforce — the unified billing meter for TTS,
       *  voice-convert and diarization (db/shared/ai-entitlement.ts). */
      BILLING_METER_MODE?: string
      /**
       * Platform-wide daily AI spend ceiling in US dollars, checked before
       * every paid AI call in this worker too — TTS, voice-convert,
       * diarization (db/shared/ai-spend-ceiling.ts, AQU-1869). Unset →
       * $500/day; "0" blocks all paid AI; "off" switches the ceiling off.
       * Keep this value identical to auth-worker's.
       */
      AI_DAILY_SPEND_CEILING_USD?: string
      /**
       * Org credit caps, shared with auth-worker's llm/agent rails (spec
       * § Config). The TTS pre-check reads these and is log-only unless
       * CREDIT_ENFORCE === "true" or the org sets `credits.enforce`.
       */
      CREDIT_MARKUP?: string
      CREDIT_AGENT_MARKUP?: string
      CREDIT_DAILY_CAP?: string
      CREDIT_WEEKLY_CAP?: string
      CREDIT_ENFORCE?: string
      /**
       * AQU-1856 R2 orphan sweep (r2-gc-cron.ts): `off` skips it, `dry-run`
       * reports without deleting, unset/anything else sweeps. A var so the
       * sweep can be stopped or shadowed without waiting on a release.
       */
      R2_GC_MODE?: string
      /**
       * AQU-1833 projection-snapshot sweep (projection-snapshot-cron.ts): `off`
       * skips it, unset/anything else runs it. A var so the sweep can be
       * stopped without waiting on a release — a skipped night only means the
       * next rebuild replays further back.
       */
      PROJECTION_SNAPSHOT_MODE?: string
      /**
       * AQU-2145 progress self-heal sweep (progress-selfheal-cron.ts): `off`
       * skips it, unset/anything else runs it. A var so the sweep can be
       * stopped without waiting on a release — a skipped night only means a
       * file whose progress rows fell behind its audio events stays wrong one
       * more day.
       */
      PROGRESS_SELFHEAL_MODE?: string
      /** Google Drive folder sync (drive/): the service-account key JSON a
       *  linked folder is shared with. Unset = Drive linking answers 503. */
      GOOGLE_SERVICE_ACCOUNT_JSON?: string
      /** One poller per linked Drive folder (drive/drive-poller-do.ts). */
      DriveFolderPoller?: DurableObjectNamespace
      /** Milliseconds between Drive folder passes (default 15000, floor 5000). */
      DRIVE_POLL_INTERVAL_MS?: string
    }
  }
}

type Env = Cloudflare.Env

function routeProjectSync(request: Request, env: Env): Response | Promise<Response> | null {
  const url = new URL(request.url)
  const projectSyncMatch = url.pathname.match(/^\/parties\/project-sync\/([^/]+)\/?$/)
  if (!projectSyncMatch) return null
  if (!env.ProjectSync) {
    return new Response("ProjectSync DO not bound", { status: 503 })
  }

  const projectId = decodeURIComponent(projectSyncMatch[1])
  const id = env.ProjectSync.idFromName(projectId)
  const stub = env.ProjectSync.get(id)
  const inner = new URL(request.url)
  inner.pathname = "/connect"
  inner.searchParams.set("project", projectId)
  return stub.fetch(new Request(inner.toString(), request))
}

/** Path prefix when the worker is mounted under the API subdomain via
 *  Workers Routes (`api.aquilla.app/sync/*`). Stripped before any routing so
 *  the handlers keep their bare paths (`/events`, `/parties/...`,
 *  `/api/v1/...`). Mirrors identity's `/identity` strip. Conditional, so
 *  direct `workers.dev` / local `wrangler dev` calls (no prefix) keep
 *  working unchanged. Pre-migration this was `/api/sync` under the apex. */
const APEX_PREFIX = "/sync"

/** The mount prefix a request arrived under ("" when reached directly). */
function apexPrefixOf(request: Request): string {
  const { pathname } = new URL(request.url)
  return pathname === APEX_PREFIX || pathname.startsWith(`${APEX_PREFIX}/`) ? APEX_PREFIX : ""
}

function stripApexPrefix(request: Request): Request {
  const url = new URL(request.url)
  if (url.pathname !== APEX_PREFIX && !url.pathname.startsWith(`${APEX_PREFIX}/`)) {
    return request
  }
  url.pathname = url.pathname.slice(APEX_PREFIX.length) || "/"
  // Preserve method, headers (incl. `Upgrade: websocket`), and body so WS
  // upgrades and POST bodies survive the rewrite.
  return new Request(url.toString(), request)
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Must run before CORS / route matching — those test bare paths. The
    // stripped prefix is kept for handlers that must echo the PUBLIC URL
    // (MCP OAuth discovery advertises where clients reach this worker).
    const mountPrefix = apexPrefixOf(request)
    request = stripApexPrefix(request)

    // OPTIONS must still complete so browsers can receive the guarded error
    // response for the real request instead of hiding it behind a CORS error.
    const preflight = handleCorsPreflight(request)
    if (preflight) return preflight

    // Static and data-free, so it answers ahead of the environment guards and
    // the Postgres handle below.
    const robots = handleRobotsTxt(request)
    if (robots) return robots

    const environmentError = deploymentEnvironmentError(request.url, env)
    if (environmentError) {
      console.error("Refusing request with cross-environment worker bindings", {
        environmentError,
      })
      return withCors(
        new Response("Worker deployment configuration does not match this API environment", {
          status: 503,
        }),
        request,
      )
    }

    // Separate from the binding check above: that one only fires on the two
    // first-party API hostnames, while the auth bypass is unsafe on ANY
    // deployed worker (workers.dev aliases and PR previews included).
    const bypassError = unauthenticatedBypassError(env)
    if (bypassError) {
      console.error("Refusing request with the sync auth bypass enabled", { bypassError })
      return withCors(
        new Response("Worker deployment configuration does not match this API environment", {
          status: 503,
        }),
        request,
      )
    }

    // Postgres (Neon) is the only datastore. Serve AQUILLA_PG via the
    // D1-compatible Postgres shim (per-request connection, closed after the
    // response). HYPERDRIVE is required — without it we fail fast instead of
    // falling through to an empty local D1 (the D1→Neon cutover removed D1 as a
    // store; a missing binding is a deploy/config error, not a fallback).
    if (!env.HYPERDRIVE) {
      return new Response(
        "HYPERDRIVE not bound — Postgres is required (D1 has been removed as a datastore)",
        { status: 500 },
      )
    }
    const pgShim: { close(): Promise<void> } = makePostgres(env.HYPERDRIVE.connectionString)
    // AQU-1352 P1: resolveProjectRoleShared reads the resolver mode off this handle.
    setAccessGrantsMode(pgShim as unknown as AquillaDb, env.ACCESS_GRANTS_RESOLVER)
    // The runtime injects a full R2Bucket regardless of our narrower
    // LFS_SRC type above — wrap it once here so every downstream route only
    // ever holds a get/head/list handle, never put/delete.
    const rawLfsSrc = env.LFS_SRC as unknown as R2Bucket | undefined
    env = {
      ...env,
      AQUILLA_PG: pgShim as unknown as AquillaDb,
      LFS_SRC: rawLfsSrc ? asReadonlyR2(rawLfsSrc) : undefined,
      // Drop recipients that bounced for good (db/shared/email-suppressions.ts).
      EMAIL: withEmailSuppressions(env.EMAIL, pgShim as unknown as AquillaDb),
    }
    // AQU-1835: routes hand post-response work to ctx.waitUntil (comment
    // notification emails, linked-project notify, import notifies) and keep
    // querying on the connection above. Hand them a context that RECORDS those
    // registrations, so the `finally` below can release the connection once
    // they have settled instead of the moment the Response returns — which
    // used to make those queries race `end()` and lose silently.
    // See lib/background-work.ts.
    const background = trackBackgroundWork(ctx)
    const routeCtx = background.ctx
    try {
    // Uptime probe for monitor-worker/. Runs after the shim so it exercises the
    // real Postgres path, and ahead of every auth-gated route.
    const healthResponse = await handleHealthRequest(request, {
      db: env.AQUILLA_PG,
      r2: env.SNAPSHOTS,
    })
    if (healthResponse) return healthResponse
    // Dev and previews only: an Agent API credential must belong to someone on
    // the dev access list. Ahead of every route so none can skip it.
    const devAccessResponse = await devAccessRefusal(request, env)
    if (devAccessResponse) return withCors(devAccessResponse, request)
    const projectArchiveResponse = await handleProjectArchiveRequest(request, env, notifyProjectDo)
    if (projectArchiveResponse) return projectArchiveResponse
    // AQU-346: eject a removed member's live WS sessions + denylist their
    // still-valid tokens on the per-project DO.
    const memberRemovedResponse = await handleMemberRemovedRequest(
      request,
      env,
      notifyProjectDoMemberRemoved,
    )
    if (memberRemovedResponse) return memberRemovedResponse
    // [Pen test 2026-08-17] sync a live connection's cached role after a
    // direct project-member role change, without forcing a reconnect.
    const memberRoleChangedResponse = await handleMemberRoleChangedRequest(
      request,
      env,
      notifyProjectDoMemberRoleChanged,
    )
    if (memberRoleChangedResponse) return memberRoleChangedResponse
    const projectSettingsChangedResponse = await handleProjectSettingsChangedRequest(request, env)
    if (projectSettingsChangedResponse) return projectSettingsChangedResponse
    // AQU-1828: drop the DO's cached "project has no Monday link" answer.
    const mondayLinkChangedResponse = await handleMondayLinkChangedRequest(request, env)
    if (mondayLinkChangedResponse) return mondayLinkChangedResponse
    const contextualActivityResponse = await handleContextualActivityRequest(request, env)
    if (contextualActivityResponse) return contextualActivityResponse
    const rebuildResponse = await handleRebuildProjectionRequest(request, env)
    if (rebuildResponse) return rebuildResponse
    const rebuildFtsResponse = await handleRebuildFtsRequest(request, env)
    if (rebuildFtsResponse) return rebuildFtsResponse
    // Must precede handleAdminRequest: that handler owns the rest of /admin/*
    // and 404s anything it does not recognise.
    const dbTimeoutsResponse = await handleDbTimeoutsRequest(request, env)
    if (dbTimeoutsResponse) return dbTimeoutsResponse
    const dbStuckSessionsResponse = await handleDbStuckSessionsRequest(request, env)
    if (dbStuckSessionsResponse) return dbStuckSessionsResponse
    const adminResponse = await handleAdminRequest(request, env)
    if (adminResponse) return adminResponse
    const checkingResponse = await handleCheckingRequest(request, env, ctx)
    if (checkingResponse) {
      checkingResponse.headers.set("Cache-Control", "no-store")
      return withCors(checkingResponse, request)
    }
    const publishedResponse = await handlePublishedRequest(request, env, mountPrefix)
    if (publishedResponse) {
      // Revoking has to take effect on the next read.
      publishedResponse.headers.set("Cache-Control", "no-store")
      return withCors(publishedResponse, request)
    }
    const audioResponse = await handleAudioRequest(request, env)
    if (audioResponse) return audioResponse
    // AQU-777: per-cell attachment bytes. Its own R2 prefix and its own
    // allow-listed content types — see cell-attachments.ts for why this is a
    // sibling of the audio route rather than a flag on it.
    const attachmentResponse = await handleCellAttachmentRequest(request, env)
    if (attachmentResponse) return attachmentResponse
    const voiceConvertResponse = await handleVoiceConvertRequest(request, env)
    if (voiceConvertResponse) return withCors(voiceConvertResponse, request)
    const voiceReferenceResponse = await handleVoiceReferenceRequest(request, env)
    if (voiceReferenceResponse) return withCors(voiceReferenceResponse, request)
    const customVoiceResponse = await handleCustomVoiceRequest(request, env)
    if (customVoiceResponse) return withCors(customVoiceResponse, request)
    const ttsResponse = await handleTtsRequest(request, env)
    if (ttsResponse) return withCors(ttsResponse, request)
    // AQU-2299: ElevenLabs, bring-your-own-key (the key rides each request).
    const elevenLabsResponse = await handleElevenLabsRequest(request, env)
    if (elevenLabsResponse) return withCors(elevenLabsResponse, request)
    const diarizationResponse = await handleDiarizationRequest(request, env)
    if (diarizationResponse) return withCors(diarizationResponse, request)
    const eventsReadResponse = await handleEventsReadRequest(request, env)
    if (eventsReadResponse) return withCors(eventsReadResponse, request)
    const validatorsReadResponse = await handleValidatorsReadRequest(request, env)
    if (validatorsReadResponse) return withCors(validatorsReadResponse, request)
    const cellsAuditReadResponse = await handleCellsAuditReadRequest(request, env)
    if (cellsAuditReadResponse) return withCors(cellsAuditReadResponse, request)
    const filesReadResponse = await handleFilesReadRequest(request, env)
    if (filesReadResponse) return withCors(filesReadResponse, request)
    // Smart Extensions apiRev 7: cells by canonical ref across files.
    const cellsByRefResponse = await handleCellsByRefRequest(request, env)
    if (cellsByRefResponse) return withCors(cellsByRefResponse, request)
    const progressReadResponse = await handleProgressReadRequest(request, env)
    if (progressReadResponse) return withCors(progressReadResponse, request)

    // AQU-1092…1098: the project's plan board (units + target dates + Done).
    const planResponse = await handlePlanRequest(request, env)
    if (planResponse) return withCors(planResponse, request)
    // AQU-1885: `ctx` lets the colo-shared ordering-cache write run off the
    // response's critical path.
    const cellsReadResponse = await handleCellsReadRequest(request, env, ctx)
    if (cellsReadResponse) return withCors(cellsReadResponse, request)
    const cellConfidenceResponse = await handleCellConfidenceRequest(request, env)
    if (cellConfidenceResponse) return withCors(cellConfidenceResponse, request)
    const healthRollupResponse = await handleHealthRollupRequest(request, env)
    if (healthRollupResponse) return withCors(healthRollupResponse, request)
    const cellAudioReadResponse = await handleCellAudioReadRequest(request, env)
    if (cellAudioReadResponse) return withCors(cellAudioReadResponse, request)
    // Omnilingual ASR zero-shot examples + their signed audio (spec §2).
    const transcriptionExamplesResponse = await handleTranscriptionExamplesRequest(request, env, mountPrefix)
    if (transcriptionExamplesResponse) return withCors(transcriptionExamplesResponse, request)
    const cellLinksReadResponse = await handleCellLinksReadRequest(request, env)
    if (cellLinksReadResponse) return withCors(cellLinksReadResponse, request)
    const cellMorphReadResponse = await handleCellMorphReadRequest(request, env)
    if (cellMorphReadResponse) return withCors(cellMorphReadResponse, request)
    // AQU-1694: Bridge 1 links (pack word ↔ source token), read and written.
    const sourceAlignmentResponse = await handleSourceWordAlignmentRequest(request, env)
    if (sourceAlignmentResponse) return withCors(sourceAlignmentResponse, request)
    const cellHistoryResponse = await handleCellHistoryReadRequest(request, env)
    if (cellHistoryResponse) return withCors(cellHistoryResponse, request)
    const removedCellsResponse = await handleRemovedCellsReadRequest(request, env)
    if (removedCellsResponse) return withCors(removedCellsResponse, request)
    // AQU-2682: may this caller declare source audio (every language)?
    const sourceAudioAccessResponse = await handleSourceAudioAccessRequest(request, env)
    if (sourceAudioAccessResponse) return withCors(sourceAudioAccessResponse, request)
    const memberActivityResponse = await handleMemberActivityReadRequest(request, env)
    if (memberActivityResponse) return withCors(memberActivityResponse, request)
    const staleSourceResponse = await handleStaleSourceRequest(request, env)
    if (staleSourceResponse) return withCors(staleSourceResponse, request)
    const linkSyncResponse = await handleLinkSyncRequest(request, env, routeCtx)
    if (linkSyncResponse) return withCors(linkSyncResponse, request)
    const mergeSiblingResponse = await handleMergeSiblingRequest(request, env)
    if (mergeSiblingResponse) return withCors(mergeSiblingResponse, request)
    const linkCursorBatchesResponse = await handleLinkCursorBatchesRequest(request, env)
    if (linkCursorBatchesResponse) return withCors(linkCursorBatchesResponse, request)
    const commentsReadResponse = await handleCommentsReadRequest(request, env)
    if (commentsReadResponse) return withCors(commentsReadResponse, request)
    const attachmentsReadResponse = await handleCellAttachmentsReadRequest(request, env)
    if (attachmentsReadResponse) return withCors(attachmentsReadResponse, request)
    // More specific than /concepts — that route is $-anchored, this one is the
    // per-term occurrence page (AQU-1192).
    const conceptOccurrencesResponse = await handleConceptOccurrencesRequest(request, env)
    if (conceptOccurrencesResponse) return withCors(conceptOccurrencesResponse, request)
    const terminologyScanResponse = await handleTerminologyScanRequest(request, env)
    if (terminologyScanResponse) return withCors(terminologyScanResponse, request)
    const conceptsReadResponse = await handleConceptsReadRequest(request, env)
    if (conceptsReadResponse) return withCors(conceptsReadResponse, request)
    const termPronunciationResponse = await handleTermPronunciationRequest(request, env)
    if (termPronunciationResponse) return withCors(termPronunciationResponse, request)
    const btReadResponse = await handleCellBacktranslationsReadRequest(request, env)
    if (btReadResponse) return withCors(btReadResponse, request)
    const glossReadResponse = await handleCellGlossesReadRequest(request, env)
    if (glossReadResponse) return withCors(glossReadResponse, request)
    // AQU-2308: every hand-set milestone on one file. Anchors only — the
    // covered cells are resolved in the browser against the file's live cell
    // order, so there is no second source of truth to disagree with.
    const fileMilestonesReadResponse = await handleFileMilestonesReadRequest(request, env)
    if (fileMilestonesReadResponse) return withCors(fileMilestonesReadResponse, request)
    const externalReadResponse = await handleExternalReadRequest(request, env)
    if (externalReadResponse) return withCors(externalReadResponse, request)
    // AQU-1233: agent-facing comment reads. Its own module (rather than another
    // arm of read-routes) because it re-uses that file's auth/scope gate —
    // registering it here keeps the dependency one-directional.
    const externalCommentsResponse = await handleExternalCommentsRequest(request, env)
    if (externalCommentsResponse) return withCors(externalCommentsResponse, request)
    // AQU-1229: Living Memory reads. Mounted after the general external reads —
    // both regexes are $-anchored so neither can shadow the other, but the
    // memory paths extend .../files/:fileId/cells, so keeping the narrower
    // suffix routes second matches the ordering convention above.
    const externalMemoryReadResponse = await handleExternalMemoryReadRequest(request, env)
    if (externalMemoryReadResponse) return withCors(externalMemoryReadResponse, request)
    // AQU-2195: style-rule reads (the Rules page's Style rules section).
    const externalStyleRulesResponse = await handleExternalStyleRulesReadRequest(request, env)
    if (externalStyleRulesResponse) return withCors(externalStyleRulesResponse, request)
    // AQU-858: agent-callable round-trip export (the mirror of the artifact
    // import tools). Its path (.../files/:fileId/export) is disjoint from the
    // external read routes above, so ordering is for readability only.
    const externalExportResponse = await handleExternalExportRequest(request, env)
    if (externalExportResponse) return withCors(externalExportResponse, request)
    // AQU-1231: quality signals (health / coverage / term consistency). Its own
    // handler because read-routes.ts is already at the file-size ceiling.
    const externalQualityResponse = await handleExternalQualityRequest(request, env)
    if (externalQualityResponse) return withCors(externalQualityResponse, request)
    // /search/passages must be checked BEFORE /search — PATH_RE for /search is
    // anchored with $ so it won't match /search/passages, but ordering here
    // makes the intent explicit and guards against future regex changes.
    const searchPassagesResponse = await handleSearchPassagesRequest(request, env)
    if (searchPassagesResponse) return withCors(searchPassagesResponse, request)
    const searchResponse = await handleSearchReadRequest(request, env)
    if (searchResponse) return withCors(searchResponse, request)
    const branchingPassagesResponse = await handleBranchingSearchPassagesRequest(request, env)
    if (branchingPassagesResponse) return withCors(branchingPassagesResponse, request)
    const branchingSearchResponse = await handleBranchingSearchRequest(request, env)
    if (branchingSearchResponse) return withCors(branchingSearchResponse, request)
    const parallelsResponse = await handleParallelsRequest(request, env)
    if (parallelsResponse) return withCors(parallelsResponse, request)
    const bulkImportResponse = await handleBulkImportRequest(request, env, routeCtx)
    if (bulkImportResponse) return bulkImportResponse
    const importReconcileResponse = await handleImportReconcileRequest(request, env, routeCtx)
    if (importReconcileResponse) return importReconcileResponse
    const bulkMorphImportResponse = await handleBulkMorphImportRequest(request, env)
    if (bulkMorphImportResponse) return bulkMorphImportResponse
    // GitLab webhook receiver + daemon inbox (AQU-XXXX). The receiver is called by
    // GitLab itself, which cannot send x-migrate-runner, so it sits before the fence.
    if (new URL(request.url).pathname === "/migrate/webhook/gitlab") {
      const r = await handleMigrateWebhookRequest(request, env)
      if (r) return r
    }
    // AQU-1005/AQU-1007: identification fence over the whole /migrate/*
    // surface — blocks header-less runners (503 + source log) and gives every
    // allowed run an audit trail. See lib/migrate-fence.ts.
    const migrateFence = migrateFenceResponse(request, env, routeCtx)
    if (migrateFence) return migrateFence
    const migrateIngestResponse = await handleMigrateIngestRequest(request, env)
    if (migrateIngestResponse) return migrateIngestResponse
    const migrateSettingsResponse = await handleMigrateSettingsRequest(request, env)
    if (migrateSettingsResponse) return migrateSettingsResponse
    const migrateProjectResponse = await handleMigrateProjectRequest(request, env)
    if (migrateProjectResponse) return migrateProjectResponse
    const migrateEventIdsResponse = await handleMigrateEventIdsRequest(request, env)
    if (migrateEventIdsResponse) return migrateEventIdsResponse
    const migrateCellIdsResponse = await handleMigrateCellIdsRequest(request, env)
    if (migrateCellIdsResponse) return migrateCellIdsResponse
    const migrateFinalizeResponse = await handleMigrateFinalizeRequest(request, env)
    if (migrateFinalizeResponse) return migrateFinalizeResponse
    const migrateAudioResponse = await handleMigrateAudioRequest(request, env)
    if (migrateAudioResponse) return migrateAudioResponse
    const migrateAudioCopyResponse = await handleMigrateAudioCopyRequest(request, env)
    if (migrateAudioCopyResponse) return migrateAudioCopyResponse
    const migrateSourceArtifactCopyResponse = await handleMigrateSourceArtifactCopyRequest(request, env)
    if (migrateSourceArtifactCopyResponse) return migrateSourceArtifactCopyResponse
    const migrateOrgTeamMapsResponse = await handleMigrateOrgTeamMapsRequest(request, env)
    if (migrateOrgTeamMapsResponse) return migrateOrgTeamMapsResponse
    const migrateGroupsResponse = await handleMigrateGroupsRequest(request, env)
    if (migrateGroupsResponse) return migrateGroupsResponse
    const personalProjectResponse = await handleMigratePersonalProjectRequest(request, env)
    if (personalProjectResponse) return personalProjectResponse
    const migrateUsersReadResponse = await handleMigrateUsersReadRequest(request, env)
    if (migrateUsersReadResponse) return migrateUsersReadResponse
    const migrateWebhookInbox = await handleMigrateWebhookRequest(request, env)
    if (migrateWebhookInbox) return migrateWebhookInbox
    const sourceUploadResponse = await handleSourceUploadRequest(request, env)
    if (sourceUploadResponse) return sourceUploadResponse
    // AQU-2459: one revision of a file's source side (handler adds CORS).
    const revisionsResponse = await handleRevisionsRequest(request, env, routeCtx)
    if (revisionsResponse) return revisionsResponse
    // Google Drive folder links (drive/; handler adds CORS).
    const driveLinksResponse = await handleDriveLinksRequest(request, env)
    if (driveLinksResponse) return driveLinksResponse
    const exportSourceResponse = await handleExportSourceRequest(request, env)
    if (exportSourceResponse) return exportSourceResponse
    const originalDownloadResponse = await handleOriginalDownloadRequest(request, env)
    if (originalDownloadResponse) return originalDownloadResponse
    const originalsBundleResponse = await handleOriginalsBundleRequest(request, env)
    if (originalsBundleResponse) return originalsBundleResponse
    const eventsWriteResponse = await handleEventsWriteRequest(request, env, routeCtx)
    if (eventsWriteResponse) return withCors(eventsWriteResponse, request)

    // AQU-533: Agent API changeset engine (external command layer).
    const externalChangesetsResponse = await handleExternalChangesetsRequest(request, env, routeCtx)
    if (externalChangesetsResponse) return withCors(externalChangesetsResponse, request)

    // AQU-926: session-token changeset routes (/api/v1/changesets/*) — the
    // in-app agent harness + review card drive the same engine with the
    // browser's sync token. Disjoint from /api/v1/external/* and
    // /api/v1/projects/* so ordering here is not load-bearing.
    const sessionChangesetsResponse = await handleSessionChangesetsRequest(request, env, routeCtx)
    if (sessionChangesetsResponse) return withCors(sessionChangesetsResponse, request)

    // AQU-533: Agent API remote MCP server (tools-only, streamable HTTP).
    // The OAuth discovery document it points 401s at (RFC 9728) sits beside it.
    const mcpResourceMetadata = handleMcpProtectedResourceRequest(request, env, mountPrefix)
    if (mcpResourceMetadata) return withCors(mcpResourceMetadata, request)
    const externalMcpResponse = await handleExternalMcpRequest(request, env, routeCtx, mountPrefix)
    if (externalMcpResponse) return withCors(externalMcpResponse, request)

    // AQU-533 (W2-B): Agent API source-artifact upload / inspect.
    const externalArtifactsResponse = await handleExternalArtifactsRequest(request, env)
    if (externalArtifactsResponse) return withCors(externalArtifactsResponse, request)
    // Signed upload URLs minted by the MCP create_upload_url tool.
    const uploadTicketResponse = await handleUploadTicketRequest(request, env)
    if (uploadTicketResponse) return withCors(uploadTicketResponse, request)

    // AQU-1762: Agent API knowledge-base (reference document) upload / list.
    // Bridged to auth-worker, which owns extraction + indexing.
    // Omnilingual ASR spec §7: agent transcription + ZS warm-up status.
    const externalTranscriptionResponse = await handleExternalTranscriptionRequest(request, env, mountPrefix)
    if (externalTranscriptionResponse) return withCors(externalTranscriptionResponse, request)
    const externalKnowledgeResponse = await handleExternalKnowledgeRequest(request, env)
    if (externalKnowledgeResponse) return withCors(externalKnowledgeResponse, request)

    // AQU-1294: partner intake template + agent skills. Static text / pure
    // transforms, unauthenticated like the command docs below.
    const externalSetupTemplateResponse = await handleExternalSetupTemplateRequest(request)
    if (externalSetupTemplateResponse) return withCors(externalSetupTemplateResponse, request)
    const externalSkillsResponse = handleExternalSkillsRequest(request)
    if (externalSkillsResponse) return withCors(externalSkillsResponse, request)
    // AQU-2581: app help from the public help site (REST half of get_help).
    const externalHelpResponse = await handleExternalHelpRequest(request, env)
    if (externalHelpResponse) return withCors(externalHelpResponse, request)

    // Static command documentation (the REST half of describe_command).
    // Unauthenticated like the discovery root, and mounted with it so both sit
    // just ahead of the 404 fallback.
    const externalCommandsDocResponse = handleExternalCommandsDocRequest(request)
    if (externalCommandsDocResponse) return withCors(externalCommandsDocResponse, request)

    // Agent API discovery root + JSON 404 fallback. MUST stay after every
    // other /api/v1/external/* handler — it claims the root and anything the
    // real handlers didn't match, so a cold-start agent always gets a
    // self-describing JSON response instead of a bare "not found".
    const externalDiscoveryResponse = handleExternalDiscoveryRequest(request)
    if (externalDiscoveryResponse) return withCors(externalDiscoveryResponse, request)

    const projectSyncResponse = routeProjectSync(request, env)
    if (projectSyncResponse) return projectSyncResponse

    return new Response("not found", { status: 404 })
    } finally {
      ctx.waitUntil(background.closeWhenSettled(pgShim))
    }
  },
}

// AQU-1005: requests slower than this are logged even when they SUCCEED. The
// Aug 25–26 storms were invisible for 90 minutes because only 4xx/5xx shipped:
// the SPA aborts at 15s and a client-aborted request produces no server-side
// error at all, so a saturated DB looked like a clean log until it collapsed.
// A [slow-request] line — in `pnpm dev` output or PostHog Logs — is a defect
// to investigate, not noise.
const SLOW_REQUEST_MS = 5_000

export default {
  // Observability wrapper: 4xx/5xx responses, unhandled throws, and >5s
  // requests are shipped to PostHog Logs (fire-and-forget; no-op when
  // POSTHOG_KEY is unset) so /audio and /events failures — and silent
  // saturation — are queryable without a repro.
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const startedAt = Date.now()
    // Secrets Store overlay: SS_<NAME> bindings supply env.<NAME> (db/shared/
    // secrets-store-overlay.ts); the Worker secret stays the fallback.
    env = await withStoreSecrets(env)
    let response: Response
    try {
      response = await worker.fetch(request, env, ctx)
    } catch (err) {
      const path = redactLogPath(new URL(request.url).pathname)
      ctx.waitUntil(
        shipLog(env, "aquilla-sync-worker", "error", `unhandled: ${request.method} ${path}`, {
          "http.method": request.method,
          "http.path": path,
          "http.duration_ms": Date.now() - startedAt,
          "error.message": err instanceof Error ? err.message : String(err),
        }),
      )
      throw err
    }
    const durationMs = Date.now() - startedAt
    if (durationMs >= SLOW_REQUEST_MS) {
      // OPS-42: `redactLogPath`, not `url.pathname` — [slow-request] fires on
      // SUCCESSFUL requests too and lands in Cloudflare Workers Logs, so an
      // access-link redeem that merely ran slowly would log a live token.
      const path = redactLogPath(new URL(request.url).pathname)
      console.warn(
        `[slow-request] ${request.method} ${path} took ${durationMs}ms (status ${response.status})`,
      )
      ctx.waitUntil(
        shipLog(env, "aquilla-sync-worker", "warn", `slow: ${request.method} ${path} (${durationMs}ms)`, {
          "http.method": request.method,
          "http.path": path,
          "http.status": response.status,
          "http.duration_ms": durationMs,
        }),
      )
    }
    if (response.status >= 400) {
      ctx.waitUntil(shipErrorResponse(env, "aquilla-sync-worker", request, response))
    }
    return response
  },

  // Three crons on this worker: the AQU-1856 nightly R2 orphan sweep, the
  // AQU-1833 projection-snapshot sweep, and the AQU-2145 progress self-heal
  // sweep. Unlike `fetch` above, each builds its own Postgres handle
  // (r2-gc-cron.ts / projection-snapshot-cron.ts / progress-selfheal-cron.ts),
  // since the scheduled entrypoint never passes through that wrapper.
  //
  // All three are bounded and resumable, so a cron that throws is logged and
  // swallowed: the runtime's retry would otherwise thrash on a bad night, and
  // a missed night costs only progress, never correctness.
  async scheduled(
    controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    env = await withStoreSecrets(env)
    if (controller.cron === R2_GC_CRON) {
      try {
        await runR2GcSweep(env)
      } catch (err) {
        console.error("[r2-gc] sweep failed:", err)
      }
      return
    }
    if (controller.cron === PROJECTION_SNAPSHOT_CRON) {
      try {
        await runProjectionSnapshotSweep(env)
      } catch (err) {
        console.error("[projection-snapshot] sweep failed:", err)
      }
      return
    }
    if (controller.cron === PROGRESS_SELFHEAL_CRON) {
      try {
        await runProgressSelfHealSweep(env)
      } catch (err) {
        console.error("[progress-selfheal] sweep failed:", err)
      }
      return
    }
    console.warn(`[cron] unrecognized schedule ${controller.cron} — ignoring`)
  },

  // Side-effect queue consumer (AQU-1824). Comment / @mention mail is resolved
  // and sent here rather than in the request that created the comment, so a
  // provider blip is retried instead of lost and a wide fan-out is not bounded
  // by one invocation's subrequest budget.
  //
  // Postgres is set up exactly as `fetch` does it — a per-invocation shim over
  // HYPERDRIVE, closed when the batch is done. The handler throws on a missing
  // binding rather than acking: a config error must leave the messages on the
  // queue, not silently consume them.
  async queue(
    batch: MessageBatch<import("./side-effects/types").SideEffectMessage>,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    env = await withStoreSecrets(env)
    if (!env.HYPERDRIVE) {
      throw new Error(
        "HYPERDRIVE not bound — the side-effect queue consumer needs Postgres",
      )
    }
    const pgShim: { close(): Promise<void> } = makePostgres(env.HYPERDRIVE.connectionString)
    setAccessGrantsMode(pgShim as unknown as AquillaDb, env.ACCESS_GRANTS_RESOLVER)
    try {
      await handleSideEffectBatch(batch, {
        ...env,
        AQUILLA_PG: pgShim as unknown as AquillaDb,
        EMAIL: withEmailSuppressions(env.EMAIL, pgShim as unknown as AquillaDb),
      })
    } finally {
      ctx.waitUntil(pgShim.close())
    }
  },
}
