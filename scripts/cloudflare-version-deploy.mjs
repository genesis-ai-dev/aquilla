import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"
// The real stream by name: under the root vitest config the `process` global
// is a browser shim that has no stderr.
import { stderr as parentStderr } from "node:process"
import { deploymentExpectation } from "./cloudflare-deployment-manifest.mjs"
import { assertSafeDeploymentArtifacts } from "./verify-deployment-artifacts.mjs"
import { verifyLiveEnvironment } from "./verify-live-environment.mjs"
import {
  retryWhileVersionNotFound,
  verifyActiveDeployment,
  verifyWorkerVersion,
} from "./verify-worker-deployment.mjs"

// `teeStderr` is for a caller that has to read what the command said when it
// failed: stderr still reaches the log as it is written, and a failure carries
// a copy on `error.stderr`.
function spawnAndWait(spawnCommand, command, args, { cwd, env, teeStderr = false }) {
  const child = spawnCommand(command, args, {
    cwd,
    env,
    stdio: teeStderr ? ["inherit", "inherit", "pipe"] : "inherit",
  })
  let stderr = ""
  child.stderr?.on("data", (chunk) => {
    stderr += chunk
    parentStderr.write(chunk)
  })

  return new Promise((resolve, reject) => {
    child.once("error", reject)
    // With a pipe open, `exit` can fire before the last of stderr has been
    // read; `close` is after it.
    child.once(child.stderr ? "close" : "exit", (code, signal) => {
      if (signal) reject(new Error(`${command} terminated by ${signal}`))
      else if (code !== 0) {
        reject(Object.assign(new Error(`${command} exited with status ${code ?? 1}`), { stderr }))
      } else resolve()
    })
  })
}

export function parseWranglerOutput(contents, expectedType) {
  const entries = contents
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const matches = entries.filter((entry) => entry.type === expectedType)
  if (matches.length !== 1) {
    throw new Error(`Wrangler output must contain exactly one ${expectedType} entry`)
  }
  return matches[0]
}

export function versionPreviewOrigin(entry, workerName) {
  const versionId = entry.version_id
  if (typeof versionId !== "string" || !versionId) {
    throw new Error("Wrangler version-upload output did not contain a version_id")
  }
  if (entry.worker_name !== workerName) {
    throw new Error(`Wrangler uploaded ${entry.worker_name ?? "an unknown Worker"}; expected ${workerName}`)
  }
  if (typeof entry.preview_url !== "string" || !entry.preview_url) {
    throw new Error("Wrangler version-upload output did not contain a preview_url")
  }

  const previewUrl = new URL(entry.preview_url)
  const expectedPrefix = `${versionId.slice(0, 8)}-${workerName}.`
  if (
    previewUrl.protocol !== "https:"
    || !previewUrl.hostname.startsWith(expectedPrefix)
    || !previewUrl.hostname.endsWith(".workers.dev")
    || previewUrl.username
    || previewUrl.password
    || previewUrl.pathname !== "/"
    || previewUrl.search
    || previewUrl.hash
  ) {
    throw new Error(
      `Wrangler returned preview URL ${entry.preview_url}; expected https://${expectedPrefix}<account>.workers.dev`,
    )
  }
  return previewUrl.origin
}

async function verifyImmutableWebVersion(environment, previewOrigin) {
  await verifyLiveEnvironment(environment, {
    surface: "spa",
    appOrigin: previewOrigin,
    attempts: 30,
    retryAssetFallbacks: false,
    // The app preview is SPA-only. Marketing routes belong to a separate
    // Worker and are checked after promotion on the shared custom domain.
    verifyMarketingRoutes: false,
  })
  console.log(`[cloudflare-deploy] immutable web assets verified at ${previewOrigin}`)
}

async function uploadWorkerVersion({
  expectation,
  workerName,
  tag,
  message,
  spawnCommand,
}) {
  const outputDirectory = mkdtempSync(join(tmpdir(), "aquilla-wrangler-"))
  const outputPath = join(outputDirectory, "output.ndjson")
  try {
    await spawnAndWait(
      spawnCommand,
      "pnpm",
      [
        "exec",
        "wrangler",
        "versions",
        "upload",
        `--env=${expectation.environment}`,
        "--tag",
        tag,
        "--message",
        message,
      ],
      {
        cwd: expectation.directory,
        env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: outputPath },
      },
    )
    const entry = parseWranglerOutput(readFileSync(outputPath, "utf8"), "version-upload")
    const versionId = entry.version_id
    if (typeof versionId !== "string" || !versionId) {
      throw new Error("Wrangler version-upload output did not contain a version_id")
    }
    if (entry.worker_name !== workerName) {
      throw new Error(`Wrangler uploaded ${entry.worker_name ?? "an unknown Worker"}; expected ${workerName}`)
    }
    return {
      versionId,
      previewOrigin: expectation.surface === "web"
        ? versionPreviewOrigin(entry, workerName)
        : undefined,
    }
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true })
  }
}

async function promoteWorkerVersion({
  expectation,
  workerName,
  versionId,
  message,
  spawnCommand,
  poll,
}) {
  const commandEnvironment = process.env
  // `versions deploy` reads the version itself before it creates the
  // deployment, and that read can miss a version uploaded a moment ago even
  // after the binding check found it (retryWhileVersionNotFound has the
  // measurements). Nothing is promoted when it misses, and promoting one
  // version to 100% twice ends in the same place, so the command can run again.
  await retryWhileVersionNotFound(
    () => spawnAndWait(
      spawnCommand,
      "pnpm",
      [
        "exec",
        "wrangler",
        "versions",
        "deploy",
        `${versionId}@100%`,
        `--env=${expectation.environment}`,
        "--message",
        message,
        "--yes",
      ],
      { cwd: expectation.directory, env: commandEnvironment, teeStderr: true },
    ),
    { versionId, poll },
  )
  await spawnAndWait(
    spawnCommand,
    "pnpm",
    [
      "exec",
      "wrangler",
      "triggers",
      "deploy",
      `--env=${expectation.environment}`,
    ],
    { cwd: expectation.directory, env: commandEnvironment },
  )
}

function normalizedSourceId(sourceId) {
  const value = sourceId?.trim() || randomUUID()
  return value.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12)
}

export function deploymentVersionTag(workerName, environment, sourceId) {
  return `${workerName}-${environment}-${normalizedSourceId(sourceId)}`
}

export async function runVerifiedDeployment({
  surface,
  environment,
  promote = true,
  expectedWorker,
  sourceId,
  sourceLabel = "manual",
  spawnCommand = spawn,
  upload = uploadWorkerVersion,
  verifyVersion = verifyWorkerVersion,
  promoteVersion = promoteWorkerVersion,
  verifyDeployment = verifyActiveDeployment,
  verifyArtifacts = assertSafeDeploymentArtifacts,
  verifyWebPreview = verifyImmutableWebVersion,
  poll,
} = {}) {
  const expectation = deploymentExpectation(surface, environment)
  const workerName = expectedWorker ?? expectation.worker
  if (promote && workerName !== expectation.worker) {
    throw new Error(`refusing to promote ${environment} bindings to ${workerName}; expected ${expectation.worker}`)
  }
  if (surface === "web") verifyArtifacts(join(expectation.directory, "dist"))
  const tag = deploymentVersionTag(workerName, environment, sourceId)
  const message = `${sourceLabel} ${tag}`

  const uploadResult = await upload({
    expectation,
    workerName,
    tag,
    message,
    spawnCommand,
  })
  const versionId = typeof uploadResult === "string" ? uploadResult : uploadResult.versionId
  const previewOrigin = typeof uploadResult === "string" ? undefined : uploadResult.previewOrigin
  await verifyVersion(surface, environment, versionId, { workerName })

  if (surface === "web") {
    if (!previewOrigin) {
      throw new Error("refusing to promote web version without its immutable preview URL")
    }
    await verifyWebPreview(environment, previewOrigin)
  }

  if (promote) {
    await promoteVersion({
      expectation,
      workerName,
      versionId,
      message,
      spawnCommand,
      poll,
    })
    await verifyDeployment(surface, environment, versionId, { workerName })
  }

  console.log(
    `[cloudflare-deploy] surface=${surface} environment=${environment} worker=${workerName} version=${versionId} promoted=${promote}`,
  )
  return { versionId, workerName, tag, promoted: promote }
}

const isEntrypoint = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href

if (isEntrypoint) {
  runVerifiedDeployment({
    surface: process.argv[2],
    environment: process.argv[3],
    sourceId: process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA,
    sourceLabel: process.env.DEPLOY_REF_NAME || process.env.GITHUB_REF_NAME || process.env.WORKERS_CI_BRANCH || "manual",
  }).catch((error) => {
    console.error(`[cloudflare-deploy] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
