import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { workersBuildMetadata } from "./assert-workers-build-env.mjs"
import { runCommand, workersBuildPreviewAlias } from "./cloudflare-pr-preview.mjs"
import { parseWranglerOutput } from "./cloudflare-version-deploy.mjs"
import { assertSafeDeploymentArtifacts } from "./verify-deployment-artifacts.mjs"

import { cleanupStalePreviews } from "./cloudflare-preview-cleanup.mjs"
import { commentOnPreview } from "./cloudflare-preview-comment.mjs"
import { hostedPosthog, hostedPosthogEnv } from "./hosted-posthog.mjs"

export const PREVIEW_WORKERS = {
  web: "aquilla-web-preview",
  auth: "aquilla-auth-preview",
  sync: "aquilla-sync-preview",
}
const UNREADY = "https://preview-not-ready.invalid"

// AQU-1353: the one platform-admin identity a branch preview recognises, so the
// QA bots can walk /admin instead of reporting NOT CHECKED for want of a fixture.
//
// Why this cannot grant admin anywhere but a preview:
//   - This config is generated here and is deliberately independent of the
//     production Wrangler profiles. It is uploaded under PREVIEW_WORKERS.auth
//     (aquilla-auth-preview) and nowhere else; auth-worker/wrangler.toml's own
//     ADMIN_EMAILS — the live operator allowlist on aquilla-identity and
//     aquilla-dev-identity — is neither read nor written by this file.
//   - The allowlist here holds exactly ONE address, and it is a QA fixture
//     account on development storage (the same Neon dev branch and dev R2
//     bucket the preview is already bound to). No operator address appears, so
//     no human identity gains anything from a preview, and the fixture can see
//     only data the preview could already reach.
//   - Identity is still enforced on every /api/v2/admin/* call: the account has
//     to exist and the caller has to hold its password, which lives with the
//     bot runner and not in this repo. The address on its own grants nothing —
//     see auth-worker/src/middleware/platform-admin.ts.
//   - Step-up elevation stays ON below (ADMIN_REQUIRE_ELEVATION="true"), so a
//     walk exercises the real gate rather than a relaxed one. Previews declare
//     no send_email binding, so POST /admin/elevation/request answers with
//     `devCode` (non-production AND no EMAIL — routes/admin.ts) and the bot can
//     finish the flow without mail. Nothing about that path is preview-specific
//     config: production has an EMAIL binding and ENVIRONMENT="production", so
//     it fails both halves of that condition.
// Rebuilding the account: e2e/journeys/README.md § "Fixtures on development storage".
const PREVIEW_ADMIN_EMAIL = "qa-admin@local.test"

// Deliberately independent of production Wrangler profiles. Runtime secrets
// come from each parent's Previews Base, never from local .dev.vars files.
// AQU-2631 needs an unmerged schema. Keep its preview off shared dev storage.
// Remove this temporary binding after the migration reaches dev; the Neon branch
// qa-aqu-2631-login-security expires on 2026-11-30.
const ISOLATED_PREVIEW_DATABASES = {
  "aqu-2631-protect-login-methods-with-optional-authenticator": "b6fb7d3234d246758021a1cafa226050",
}
export function previewConfig(surface, { cwd, urls = {}, branch = "" }) {
  const name = PREVIEW_WORKERS[surface]
  if (!name) throw new Error(`Unknown preview surface: ${surface}`)
  const config = {
    name,
    account_id: "6a80496d1e59948a9cbaa3c643ba81d7",
    main: resolve(cwd, surface === "web" ? "worker/index.ts" : `${surface === "auth" ? "auth" : "sync"}-worker/src/index.ts`),
    compatibility_date: surface === "web" ? "2025-05-01" : "2024-12-01",
    compatibility_flags: surface === "web" ? [] : ["nodejs_compat"],
    workers_dev: true,
    preview_urls: true,
    previews: { observability: { enabled: true } },
  }
  if (surface === "web") {
    config.assets = { directory: resolve(cwd, "dist"), binding: "ASSETS", not_found_handling: "single-page-application" }
    return config
  }
  config.previews.hyperdrive = [{ binding: "HYPERDRIVE", id: ISOLATED_PREVIEW_DATABASES[branch] ?? "53581197ff7a4202a5ed0ef08537d4a6" }]
  config.previews.r2_buckets = [{ binding: "SNAPSHOTS", bucket_name: "aquilla-snapshots-dev" }]
  config.previews.version_metadata = { binding: "CF_VERSION_METADATA" }
  config.previews.vars = {
    ENVIRONMENT: "development",
    POSTHOG_HOST: hostedPosthog.ingestHost,
    POSTHOG_KEY: hostedPosthog.projectToken,
    DEPLOYMENT_WORKER_NAME: name,
    BASE_URL: urls.web ?? UNREADY,
    // AQU-730 lane wall, on as it is for the development Workers whose rows
    // previews read (the lane-grant backfill has run there). Unset, both
    // backends serve every lane to every member, so a lane-scoped change
    // cannot be walked on its own preview.
    LANE_READ_WALL: "1",
  }
  // Same durable allowlist as dev; it survives nightly database refreshes. Auth
  // checks sessions against it; sync checks Agent API credentials, which never
  // pass through auth (sync-worker/src/external/dev-access.ts).
  config.previews.kv_namespaces = [{ binding: "DEV_ACCESS_LIST", id: "9763251a3c84471bac48032d44bf3ea8" }]
  if (surface === "auth") {
    Object.assign(config.previews.vars, {
      ALGORITHM: "HS256",
      ACCESS_TOKEN_EXPIRE_MINUTES: "43200",
      SYNC_WORKER_URL: urls.sync ? `${urls.sync}/sync` : UNREADY,
      // Omnilingual ASR (infra/modal/omni_asr.py); the shared secret
      // OMNI_SHARED_SECRET lives in the auth Previews Base.
      OMNI_ASR_MODAL_URL: "https://genesis-ai-dev--aquilla-omnilingual-asr-api.us-east.modal.run",
      LEGACY_USER_MIGRATION_ENABLED: "false",
      // See PREVIEW_ADMIN_EMAIL above for why a preview carries an allowlist at
      // all, and why it names one fixture rather than the operator list.
      ADMIN_EMAILS: PREVIEW_ADMIN_EMAIL,
      ADMIN_REQUIRE_ELEVATION: "true",
      DEFAULT_LLM_MODEL: "openai/gpt-5.6-luna",
    })
    // AQU-1845 — auth previews deliberately get NO ContextualRunDriver binding,
    // even though auth-worker/wrangler.toml declares one for every real
    // environment. Cloudflare does not generate preview URLs for a Worker that
    // implements a Durable Object (see "Preview limitations" in
    // docs/DEPLOYMENT-ENVIRONMENTS.md), and `previewOrigin` treats a missing
    // URL as a hard failure — declaring the class here would risk taking the
    // whole PR preview stack down, since the web preview is built from the auth
    // preview's origin.
    //
    // AQU-2051 — the same goes for the per-document KnowledgeIndexDriver: no
    // binding here either, for the same reason.
    //
    // The cost is that routes/contextual.ts falls back to the in-request loop,
    // and routes/knowledge.ts `runIndexing` to the in-request waitUntil job, on
    // a preview — so a preview CANNOT be used to verify that either outlives
    // the request that started it. Walk those on development or production.
  } else {
    // KNOWN BROKEN AT RUNTIME, and not for want of a correct value here: sync's
    // subrequest to this origin 404s (Cloudflare's HTML edge page) even though the
    // same URL answers 401/400 from the public internet. Every sync->auth call is
    // therefore dead on previews — DraftCells, the brief-summary render, the Monday
    // push. A route that already exists on `dev` hides it, because an absent route
    // looks identical. Previews also cannot be logged (no Workers Logs, no tail, no
    // Logpush), so do not expect to debug this from here. See "Preview limitations"
    // in docs/DEPLOYMENT-ENVIRONMENTS.md.
    config.previews.vars.AUTH_WORKER_URL = urls.auth ? `${urls.auth}/identity` : UNREADY
    config.previews.durable_objects = {
      bindings: [
        { name: "ProjectSync", class_name: "ProjectSync" },
        { name: "DriveFolderPoller", class_name: "DriveFolderPoller" },
      ],
    }
    config.migrations = [
      { tag: "v1", new_sqlite_classes: ["FileSync"] },
      { tag: "v2", new_sqlite_classes: ["ProjectSync"] },
      { tag: "v3", new_sqlite_classes: ["DriveFolderPoller"] },
    ]
  }
  return config
}

export function previewOrigin(entry, surface, name) {
  // The beta API currently omits worker_name. Check it when present, and
  // always verify the complete account/Worker/branch hostname below.
  if ((entry.worker_name && entry.worker_name !== PREVIEW_WORKERS[surface])
      || entry.preview_name !== name || entry.preview_slug !== name || !entry.deployment_id) {
    throw new Error(`Unexpected ${surface} preview deployment identity`)
  }
  const value = entry.preview_urls?.[0]
  if (!value) throw new Error(`Enable Preview Deployments URLs for ${PREVIEW_WORKERS[surface]}`)
  const url = new URL(value)
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash
      || url.hostname !== `${name}-${PREVIEW_WORKERS[surface]}.blue-darkness-7674.workers.dev`) {
    throw new Error(`Unexpected ${surface} preview URL`)
  }
  return url.origin
}

export async function deployStackPreview({ cwd = process.cwd(), env = process.env, run = runCommand, verify = assertSafeDeploymentArtifacts, notify = commentOnPreview, cleanup = cleanupStalePreviews } = {}) {
  const { branch, commitSha } = workersBuildMetadata(env)
  const name = workersBuildPreviewAlias(branch)
  const temp = mkdtempSync(join(tmpdir(), "aquilla-stack-preview-"))
  const urls = {}
  let deploymentIndex = 0
  let webOutput
  const deploy = async (surface) => {
    const configPath = join(temp, `${surface}.json`)
    const outputPath = join(temp, `${deploymentIndex++}.ndjson`)
    writeFileSync(configPath, JSON.stringify(previewConfig(surface, { cwd, urls, branch })))
    await run("pnpm", ["exec", "wrangler", "preview", "--config", configPath,
      "--name", name, "--tag", commitSha, "--message", `Branch ${branch} @ ${commitSha}`], {
      cwd, env: { ...env, WRANGLER_CI_OVERRIDE_NAME: PREVIEW_WORKERS[surface], WRANGLER_OUTPUT_FILE_PATH: outputPath },
    })
    const entry = parseWranglerOutput(readFileSync(outputPath, "utf8"), "preview")
    const origin = previewOrigin(entry, surface, name)
    if (surface === "web") webOutput = { ...entry, worker_name: PREVIEW_WORKERS.web }
    if (urls[surface] && urls[surface] !== origin) throw new Error(`${surface} preview URL changed during deployment`)
    urls[surface] = origin
  }
  try {
    for (const surface of ["auth", "sync"]) {
      const configPath = join(temp, `${surface}.json`)
      writeFileSync(configPath, JSON.stringify(previewConfig(surface, { cwd, urls, branch })))
      const result = await run("pnpm", ["exec", "wrangler", "preview", "base-config", "secret", "list",
        "--config", configPath, "--json"], { cwd, env: { ...env, WRANGLER_CI_OVERRIDE_NAME: PREVIEW_WORKERS[surface] } })
      const names = new Set(JSON.parse(result.stdout).map((secret) => secret.name))
      // OPENROUTER_API_KEY backs hosted features (chat, hosted Whisper); without
      // it they 503 on the preview and QA walks cannot exercise them.
      const required = surface === "auth" ? ["SECRET_KEY", "SYNC_SECRET_KEY", "ADMIN_SECRET", "OPENROUTER_API_KEY"] : ["SYNC_SECRET_KEY", "ADMIN_SECRET"]
      const missing = required.filter((key) => !names.has(key))
      if (missing.length) throw new Error(`${PREVIEW_WORKERS[surface]} Previews Base is missing: ${missing.join(", ")}`)
    }
    // Release the Durable Object namespaces of previews whose branch is gone
    // before creating this branch's own: the account hit Cloudflare's cap of 500
    // and every deploy failed with 10067 (AQU-1396). Best-effort by design: a
    // sweep problem must never turn a healthy deploy into a failure.
    try {
      await cleanup({ cwd, env, currentAlias: name, workers: [PREVIEW_WORKERS.sync, PREVIEW_WORKERS.auth, PREVIEW_WORKERS.web] })
    } catch (error) {
      console.warn(`[preview-cleanup] skipped: ${error instanceof Error ? error.message : String(error)}`)
    }
    // Discover real Cloudflare URLs rather than guessing beta hostname formats.
    // Cross-service callbacks fail closed until all three previews are wired.
    await deploy("auth")
    await deploy("sync")
    const buildEnv = {
      ...hostedPosthogEnv(env),
      VITE_AUTH_BASE: `${urls.auth}/identity`,
      VITE_CHAT_BASE: `${urls.auth}/chat`,
      VITE_SYNC_WORKER_HOST: `${new URL(urls.sync).host}/sync`,
    }
    await run("pnpm", ["exec", "vite", "build"], { cwd, env: buildEnv })
    rmSync(join(cwd, "dist", "_redirects"), { force: true })
    verify(join(cwd, "dist"))
    await deploy("web")
    await deploy("auth")
    await deploy("sync")
    // Preserve Cloudflare's machine-readable result so its native GitHub
    // integration can attach the app URL, not just a link to the build log.
    const ciOutput = env.WRANGLER_OUTPUT_FILE_PATH || (env.WRANGLER_OUTPUT_FILE_DIRECTORY
      ? join(env.WRANGLER_OUTPUT_FILE_DIRECTORY, "wrangler-output-aquilla-preview.json") : undefined)
    if (ciOutput) {
      mkdirSync(dirname(ciOutput), { recursive: true })
      appendFileSync(ciOutput, `${JSON.stringify(webOutput)}\n`)
    }
    console.log(`[cloudflare-preview] branch=${branch} commit=${commitSha} app=${urls.web} auth=${urls.auth} sync=${urls.sync}`)
    await notify({ env, urls })
    return { name, urls }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  deployStackPreview().catch((error) => {
    console.error(`[cloudflare-preview] ${error.message}`)
    process.exitCode = 1
  })
}
