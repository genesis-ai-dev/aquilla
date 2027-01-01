import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import { isReleaseBranch } from "./release-plan.mjs"
import { hostedPosthog } from "./hosted-posthog.mjs"

const REPO_ROOT = path.resolve(import.meta.dirname, "..")
const deploymentManifest = JSON.parse(
  readFileSync(path.join(REPO_ROOT, "config", "cloudflare-deployments.json"), "utf8"),
) as {
  surfaces: Record<string, {
    directory: string
    requiredSecrets: string[]
    requiredBindings: Record<string, string>
    environments: Record<string, {
      worker: string
      apiHost?: string
      routes: string[]
      requiredSecrets?: string[]
      /** Bindings only this environment must have (AQU-2469). */
      requiredBindings?: Record<string, string>
      plainText: Record<string, string>
      deploymentOnlyPlainText?: Record<string, string>
      hyperdrives: Record<string, string>
      r2Buckets: Record<string, string>
    }>
  }>
}

function readRepoFile(...segments: string[]): string {
  return readFileSync(path.join(REPO_ROOT, ...segments), "utf8")
}

// AQU-1539: the deploy-credential contract below must hold for EVERY job that
// runs a `deploy:aquilla*` command, not a hand-maintained list of job names, so
// a newly added deploy surface cannot reintroduce the gap unnoticed.
function workflowJobs(workflow: string): { name: string; body: string }[] {
  const jobsIndex = workflow.indexOf("\njobs:\n")
  expect(jobsIndex).toBeGreaterThan(-1)
  const jobsBlock = workflow.slice(jobsIndex + "\njobs:\n".length)
  const headings = [...jobsBlock.matchAll(/^ {2}([A-Za-z0-9_-]+):$/gm)]
  expect(headings.length).toBeGreaterThan(0)
  return headings.map((heading, index) => ({
    name: heading[1],
    body: jobsBlock.slice(
      heading.index!,
      index + 1 < headings.length ? headings[index + 1].index! : undefined,
    ),
  }))
}

// The step, not the job: a `deploy:aquilla*` command only sees the `env:` of the
// step that runs it, so credentials parked on a sibling step do not count.
// Whole-line comments are dropped first — the workflow documents these very
// commands and secret names in prose, and a comment is not a credential.
function workflowSteps(job: string): string[] {
  const indices = [...job.matchAll(/^ {6}- /gm)].map((match) => match.index!)
  return indices
    .map((start, index) =>
      job.slice(start, index + 1 < indices.length ? indices[index + 1] : undefined),
    )
    .map((step) =>
      step
        .split("\n")
        .filter((line) => !/^\s*#/.test(line))
        .join("\n"),
    )
}

function tomlBlock(config: string, marker: string): string {
  const markerIndex = config.indexOf(`\n${marker}\n`)
  expect(markerIndex).toBeGreaterThan(-1)
  const start = markerIndex + 1
  const end = config.indexOf("\n[", start + marker.length)
  return config.slice(start, end === -1 ? undefined : end)
}

function environmentSection(config: string, environment: string): string {
  const start = config.indexOf(`\n[env.${environment}]\n`)
  expect(start).toBeGreaterThan(-1)
  const end = ["production", "development"]
    .filter((candidate) => candidate !== environment)
    .map((candidate) => config.indexOf(`\n[env.${candidate}]\n`, start + 2))
    .filter((index) => index > start)
    .sort((a, b) => a - b)[0] ?? -1
  return config.slice(start, end === -1 ? undefined : end)
}

describe("worker deployment environment contract", () => {
  it("keeps live deployment dispatch explicit and branch resolved", () => {
    const workflow = readRepoFile(".github", "workflows", "deploy-workers.yml")
    const triggers = workflow.slice(workflow.indexOf("\non:"), workflow.indexOf("\npermissions:"))

    expect(workflow).toContain("run: bash scripts/resolve-deployment-target.sh")
    expect(workflow.match(/name: \$\{\{ needs\.target\.outputs\.github_environment \}\}/g))
      .toHaveLength(3)
    expect(workflow).toContain("production) pnpm run deploy:aquilla:spa")
    expect(workflow).toContain("production) pnpm run deploy:aquilla:sync")
    expect(workflow).toContain("production) pnpm run deploy:aquilla:auth")
    expect(workflow).toContain("development) pnpm run deploy:aquilla:dev:spa")
    expect(workflow).toContain("development) pnpm run deploy:aquilla:dev:sync")
    expect(workflow).toContain("development) pnpm run deploy:aquilla:dev:auth")
    expect(workflow).toContain("all|web|sync-worker|auth-worker")
    expect(workflow).not.toContain("|| '--env=development'")
    expect(triggers).toContain("workflow_dispatch:")
    expect(triggers).not.toContain("push:")
  })

  it.each([
    ["workflow_dispatch", "release/2026/09/23", "production", "production", "api.aquilla.app"],
    ["workflow_dispatch", "dev", "development", "development", "api.dev.aquilla.app"],
    ["pull_request", "123/merge", "preview", "development", "api.dev.aquilla.app"],
  ])(
    "resolves %s on %s without an implicit fallback",
    (eventName, refName, wranglerEnvironment, liveEnvironment, apiHost) => {
      const result = spawnSync(
        "bash",
        [path.join(REPO_ROOT, "scripts", "resolve-deployment-target.sh"), eventName, refName],
        { encoding: "utf8", env: {} },
      )

      expect(result.status).toBe(0)
      expect(result.stdout).toContain(`wrangler_environment=${wranglerEnvironment}`)
      expect(result.stdout).toContain(`live_environment=${liveEnvironment}`)
      expect(result.stdout).toContain(`api_host=${apiHost}`)
    },
  )

  it.each(["feature/example", "development", "staging", "", "release", "main", "release/2026/9/23", "release/2026/09/23/hotfix"])(
    "rejects unauthorized live deployment ref %j",
    (refName) => {
      const result = spawnSync(
        "bash",
        [path.join(REPO_ROOT, "scripts", "resolve-deployment-target.sh"), "workflow_dispatch", refName],
        { encoding: "utf8", env: {} },
      )

      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain("ABORT:")
    },
  )

  it.each([
    ["release/2026/09/23", "release"],
    ["dev", "dev"],
  ])(
    "allows %s for the %s deploy guard",
    (branch, guardArg) => {
      const tempRepo = mkdtempSync(path.join(tmpdir(), "aquilla-deploy-guard-"))
      const guard = path.join(REPO_ROOT, "scripts", "verify-deploy-branch.sh")

      try {
        expect(spawnSync("git", ["init", "-b", branch], { cwd: tempRepo }).status).toBe(0)

        const allowed = spawnSync("bash", [guard, guardArg], {
          cwd: tempRepo,
          encoding: "utf8",
          env: { GITHUB_ACTIONS: "true", GITHUB_REF_NAME: branch },
        })
        expect(allowed.status).toBe(0)

        const rejected = spawnSync("bash", [guard, "feature/example"], {
          cwd: tempRepo,
          encoding: "utf8",
          env: { GITHUB_ACTIONS: "true", GITHUB_REF_NAME: branch },
        })
        expect(rejected.status).not.toBe(0)
        expect(rejected.stderr).toContain("requires branch 'feature/example'")
      } finally {
        rmSync(tempRepo, { recursive: true, force: true })
      }
    },
  )

  // Production must only ship from a dated release branch so every live version maps to a calver tag.
  it.each(["main", "dev", "release/2026/9/23", "release/latest"])(
    "refuses a production deploy from %s",
    (branch) => {
      const tempRepo = mkdtempSync(path.join(tmpdir(), "aquilla-deploy-guard-"))
      const guard = path.join(REPO_ROOT, "scripts", "verify-deploy-branch.sh")

      try {
        expect(spawnSync("git", ["init", "-b", branch], { cwd: tempRepo }).status).toBe(0)
        const result = spawnSync("bash", [guard, "release"], {
          cwd: tempRepo,
          encoding: "utf8",
          env: { GITHUB_ACTIONS: "true", GITHUB_REF_NAME: branch },
        })
        expect(result.status).not.toBe(0)
        expect(result.stderr).toContain("release/YYYY/MM/DD")
      } finally {
        rmSync(tempRepo, { recursive: true, force: true })
      }
    },
  )

  // release-deploy.yml runs on a schedule, so GitHub reports the default branch
  // (`dev`) while its deploy job checks out the release branch the check job
  // chose. The job names that branch in DEPLOY_REF_NAME, and the guard checks
  // it against the checkout exactly as it checks GITHUB_REF_NAME, so a checkout
  // that drifted from the chosen ref still aborts.
  describe("DEPLOY_REF_NAME names the ref a scheduled workflow chose at run time", () => {
    const guard = path.join(REPO_ROOT, "scripts", "verify-deploy-branch.sh")
    const release = "release/2026/11/02-02"

    function runGuard(gitBranch: string, env: Record<string, string>) {
      const tempRepo = mkdtempSync(path.join(tmpdir(), "aquilla-deploy-guard-"))
      try {
        expect(spawnSync("git", ["init", "-b", gitBranch], { cwd: tempRepo }).status).toBe(0)
        return spawnSync("bash", [guard, "release"], {
          cwd: tempRepo,
          encoding: "utf8",
          env: { GITHUB_ACTIONS: "true", ...env },
        })
      } finally {
        rmSync(tempRepo, { recursive: true, force: true })
      }
    }

    it("accepts the release checkout when GitHub reports dev", () => {
      const result = runGuard(release, { GITHUB_REF_NAME: "dev", DEPLOY_REF_NAME: release })
      expect(result.stderr).toBe("")
      expect(result.status).toBe(0)
      expect(result.stdout).toContain(`OK: branch '${release}'`)
    })

    it("still aborts when the checkout is not the named ref", () => {
      const result = runGuard("release/2026/11/02-01", { GITHUB_REF_NAME: "dev", DEPLOY_REF_NAME: release })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain(`CI reports branch '${release}'`)
    })

    it("without it, a scheduled run's dev ref aborts against a release checkout", () => {
      const result = runGuard(release, { GITHUB_REF_NAME: "dev" })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain("CI reports branch 'dev'")
    })

    it("is set by release-deploy.yml's deploy job from the branch the check job chose", () => {
      const workflow = readRepoFile(".github", "workflows", "release-deploy.yml")
      const deploy = workflowJobs(workflow).find((job) => job.name === "deploy")
      expect(deploy?.body).toContain("DEPLOY_REF_NAME: ${{ needs.check.outputs.branch }}")
      expect(deploy?.body).toContain("ref: ${{ needs.check.outputs.branch }}")
    })
  })

  // The Release cut workflow cuts release/YYYY/MM/DD-NN for the Nth slice cut on a given
  // day. Four checkers each decide whether a branch name counts as a release
  // branch: the three shell scripts here, plus isReleaseBranch in
  // release-plan.mjs. One shared table is what keeps their four regexes in
  // step; a shared helper alone doesn't catch a script that forgot to call it.
  describe.each([
    ["release/2026/09/24", true],
    ["release/2026/09/24-01", true],
    ["release/2026/9/23", false],
    ["release/2026/09/24-1", false],
    ["release/2026/09/24-001", false],
    ["release/latest", false],
  ])("release branch name %j", (branch, accepted) => {
    it(`isReleaseBranch returns ${accepted}`, () => {
      expect(isReleaseBranch(branch)).toBe(accepted)
    })

    it(`verify-deploy-branch.sh ${accepted ? "accepts" : "rejects"} it as "release"`, () => {
      const tempRepo = mkdtempSync(path.join(tmpdir(), "aquilla-deploy-guard-"))
      try {
        expect(spawnSync("git", ["init", "-b", branch], { cwd: tempRepo }).status).toBe(0)
        const result = spawnSync(
          "bash",
          [path.join(REPO_ROOT, "scripts", "verify-deploy-branch.sh"), "release"],
          { cwd: tempRepo, encoding: "utf8", env: { GITHUB_ACTIONS: "true", GITHUB_REF_NAME: branch } },
        )
        expect(result.status === 0).toBe(accepted)
      } finally {
        rmSync(tempRepo, { recursive: true, force: true })
      }
    })

    it(`tag-release.sh ${accepted ? "accepts" : "rejects"} it as the current branch`, () => {
      // Run outside any git repo so `git symbolic-ref` fails and the script
      // falls back to GITHUB_REF_NAME instead of this repo's real branch.
      const result = spawnSync("bash", [path.join(REPO_ROOT, "scripts", "tag-release.sh")], {
        cwd: tmpdir(),
        encoding: "utf8",
        env: { GITHUB_REF_NAME: branch, GITHUB_ACTIONS: "true" },
      })
      if (accepted) {
        expect(result.stderr).not.toContain("requires a release/YYYY/MM/DD branch")
      } else {
        expect(result.status).not.toBe(0)
        expect(result.stderr).toContain("requires a release/YYYY/MM/DD branch")
      }
    })

    it(`resolve-deployment-target.sh ${accepted ? "accepts" : "rejects"} it as a live ref`, () => {
      const result = spawnSync(
        "bash",
        [path.join(REPO_ROOT, "scripts", "resolve-deployment-target.sh"), "workflow_dispatch", branch],
        { encoding: "utf8", env: {} },
      )
      expect(result.status === 0).toBe(accepted)
      if (accepted) expect(result.stdout).toContain("wrangler_environment=production")
    })
  })

  it("keeps account_id above the first TOML table", () => {
    const config = readRepoFile("sync-worker", "wrangler.toml")
    const topLevel = config.slice(0, config.indexOf("\n["))
    const localVars = tomlBlock(config, "[vars]")

    expect(topLevel).toContain('account_id = "6a80496d1e59948a9cbaa3c643ba81d7"')
    expect(localVars).not.toContain("account_id")
  })

  it.each([
    ["wrangler.toml", "aquilla-web-local", "aquilla-web", "bash scripts/verify-deploy-branch.sh release"],
    ["sync-worker/wrangler.toml", "aquilla-sync-worker-local", "aquilla-sync-worker", "bash ../scripts/verify-deploy-branch.sh release"],
    ["auth-worker/wrangler.toml", "aquilla-identity-local", "aquilla-identity", "bash ../scripts/verify-deploy-branch.sh release"],
    ["agent-worker/wrangler.toml", "aquilla-agent-sandbox-local", "aquilla-agent-sandbox", "bash ../scripts/verify-deploy-branch.sh release"],
    ["monitor-worker/wrangler.toml", "aquilla-monitor-local", "aquilla-monitor", "bash ../scripts/verify-deploy-branch.sh release"],
    ["resource-worker/wrangler.toml", "aquilla-resources-local", "aquilla-resources", "bash ../scripts/verify-deploy-branch.sh release"],
  ])(
    "keeps the unnamed profile in %s away from production",
    (file, localName, productionName, guardCommand) => {
      const config = readRepoFile(...file.split("/"))
      const topLevel = config.slice(0, config.indexOf("\n["))
      const production = tomlBlock(config, "[env.production]")
      const productionBuild = tomlBlock(config, "[env.production.build]")

      expect(topLevel).toContain(`name = "${localName}"`)
      expect(topLevel).not.toContain(`name = "${productionName}"`)
      expect(production).toContain(`name = "${productionName}"`)
      expect(productionBuild).toContain(`command = "${guardCommand}"`)
    },
  )

  // Wrangler would inherit the top-level [observability] block, but each deployed
  // env declares its own so a top-level edit can't switch Workers Logs off.
  it.each(
    ["sync-worker/wrangler.toml", "auth-worker/wrangler.toml", "agent-worker/wrangler.toml", "monitor-worker/wrangler.toml"]
      .flatMap((file) => ["production", "development"].map((profile) => [file, profile])),
  )("keeps Workers Logs enabled in %s [env.%s]", (file, profile) => {
    const config = readRepoFile(...file.split("/"))
    const observability = tomlBlock(config, `[env.${profile}.observability]`)

    expect(observability).toContain("enabled = true")
  })

  // AQU-1166: the two DB-heavy Workers run near Hyperdrive→Neon rather than at the
  // requester's edge PoP. [placement] is not inherited by env blocks either, so a
  // deployed profile that omits its own copy silently loses co-location.
  it.each(["sync-worker/wrangler.toml", "auth-worker/wrangler.toml"])(
    "co-locates %s with Postgres via Smart Placement in every deployed profile",
    (file) => {
      const config = readRepoFile(...file.split("/"))

      for (const marker of ["[placement]", "[env.production.placement]", "[env.development.placement]"]) {
        expect(tomlBlock(config, marker)).toContain('mode = "smart"')
      }
    },
  )

  it.each([
    ["production", "production", "https://api.aquilla.app/identity"],
    ["development", "development", "https://api.dev.aquilla.app/identity"],
  ])("keeps %s sync variables in one environment", (profile, environment, authWorkerUrl) => {
    const config = readRepoFile("sync-worker", "wrangler.toml")
    const vars = tomlBlock(config, `[env.${profile}.vars]`)

    expect(vars).toContain(`ENVIRONMENT = "${environment}"`)
    expect(vars).toContain(`AUTH_WORKER_URL = "${authWorkerUrl}"`)
  })

  it.each([
    [
      "production",
      "aquilla-sync-worker",
      "api.aquilla.app",
      "aquilla-snapshots",
      "69bcc10e67464f2eaf4fe91a9141e7cd",
    ],
    [
      "development",
      "aquilla-sync-worker-dev",
      "api.dev.aquilla.app",
      "aquilla-snapshots-dev",
      "53581197ff7a4202a5ed0ef08537d4a6",
    ],
  ])(
    "keeps %s sync routing and storage isolated",
    (profile, workerName, apiHost, bucket, hyperdriveId) => {
      const config = readRepoFile("sync-worker", "wrangler.toml")
      const environment = tomlBlock(config, `[env.${profile}]`)
      const snapshots = tomlBlock(config, `[[env.${profile}.r2_buckets]]`)
      const hyperdrive = tomlBlock(config, `[[env.${profile}.hyperdrive]]`)

      expect(environment).toContain(`name = "${workerName}"`)
      expect(environment).toContain(`routes = ["${apiHost}/sync/*", "${apiHost}/robots.txt"]`)
      expect(snapshots).toContain(`bucket_name = "${bucket}"`)
      expect(hyperdrive).toContain(`id = "${hyperdriveId}"`)
    },
  )

  it.each([
    ["production", "aquilla-web", "aquilla.app/*"],
    ["development", "aquilla-web-development", "dev.aquilla.app/*"],
  ])("keeps %s SPA routing isolated", (profile, workerName, route) => {
    const config = readRepoFile("wrangler.toml")
    const environment = tomlBlock(config, `[env.${profile}]`)

    expect(environment).toContain(`name = "${workerName}"`)
    expect(environment).toContain(`routes = ["${route}"]`)
  })

  it("keeps pull-request previews on a route-free Worker", () => {
    const config = readRepoFile("wrangler.toml")
    const preview = tomlBlock(config, "[env.preview]")
    const previewAssets = tomlBlock(config, "[env.preview.assets]")

    expect(preview).toContain('name = "aquilla-web-preview"')
    expect(preview).toContain("workers_dev = true")
    expect(preview).toContain("preview_urls = true")
    expect(preview).not.toContain("routes")
    expect(previewAssets).toContain('not_found_handling = "single-page-application"')
  })

  it.each([
    [
      "production",
      "aquilla-identity",
      "api.aquilla.app",
      "https://aquilla.app",
      "aquilla-snapshots",
      "69bcc10e67464f2eaf4fe91a9141e7cd",
    ],
    [
      "development",
      "aquilla-dev-identity",
      "api.dev.aquilla.app",
      "https://dev.aquilla.app",
      "aquilla-snapshots-dev",
      "53581197ff7a4202a5ed0ef08537d4a6",
    ],
  ])(
    "keeps %s identity and chat routing isolated",
    (profile, workerName, apiHost, baseUrl, bucket, hyperdriveId) => {
      const config = readRepoFile("auth-worker", "wrangler.toml")
      const environment = tomlBlock(config, `[env.${profile}]`)
      const vars = tomlBlock(config, `[env.${profile}.vars]`)
      const snapshots = tomlBlock(config, `[[env.${profile}.r2_buckets]]`)
      const hyperdrive = tomlBlock(config, `[[env.${profile}.hyperdrive]]`)

      expect(environment).toContain(`name = "${workerName}"`)
      expect(environment).toContain(`"${apiHost}/identity/*"`)
      expect(environment).toContain(`"${apiHost}/chat/*"`)
      expect(vars).toContain(`BASE_URL = "${baseUrl}"`)
      expect(vars).toContain(`SYNC_WORKER_URL = "https://${apiHost}/sync"`)
      expect(vars).toContain(`ENVIRONMENT = "${profile}"`)
      expect(snapshots).toContain(`bucket_name = "${bucket}"`)
      expect(hyperdrive).toContain(`id = "${hyperdriveId}"`)
    },
  )

  it("keeps Cloudflare Workers Builds preview-only and repository-owned", () => {
    const rootPackage = JSON.parse(readRepoFile("package.json")) as {
      scripts?: Record<string, string>
    }
    expect(rootPackage.scripts?.["deploy:workers-build"])
      .toBe("node scripts/cloudflare-stack-preview.mjs")
    expect(rootPackage.scripts?.["build:workers-build"])
      .toBe("bash scripts/ci-build.sh")
    expect(rootPackage.scripts?.["build:workers-build:identity"])
      .toBe("CI=1 pnpm --dir auth-worker install --frozen-lockfile && pnpm --dir auth-worker run build:workers-build")
    expect(rootPackage.scripts?.["build:workers-build:sync"])
      .toBe("CI=1 pnpm --dir sync-worker install --frozen-lockfile && pnpm --dir sync-worker run build:workers-build")
    expect(rootPackage.scripts?.["deploy:workers-build:identity"])
      .toBe("pnpm --dir auth-worker run deploy:workers-build")
    expect(rootPackage.scripts?.["deploy:workers-build:sync"])
      .toBe("pnpm --dir sync-worker run deploy:workers-build")

    const workerPackage = JSON.parse(readRepoFile("sync-worker", "package.json")) as {
      scripts?: Record<string, string>
    }

    expect(workerPackage.scripts?.["build:workers-build"])
      .toContain("assert-workers-build-env.mjs")
    expect(workerPackage.scripts?.["build:workers-build"]).not.toContain("pnpm test")
    expect(workerPackage.scripts?.["deploy:workers-build"])
      .toBe("node ../scripts/cloudflare-build-deploy.mjs sync")
    expect(workerPackage.scripts?.deploy).toBe("pnpm --dir .. run deploy:aquilla:sync")

    const authPackage = JSON.parse(readRepoFile("auth-worker", "package.json")) as {
      scripts?: Record<string, string>
    }
    expect(authPackage.scripts?.["build:workers-build"])
      .toContain("assert-workers-build-env.mjs")
    expect(authPackage.scripts?.["build:workers-build"]).not.toContain("pnpm test")
    expect(authPackage.scripts?.["deploy:workers-build"])
      .toBe("node ../scripts/cloudflare-build-deploy.mjs identity")
    expect(authPackage.scripts?.deploy).toBe("pnpm --dir .. run deploy:aquilla:auth")

    const runbook = readRepoFile("docs", "runbooks", "cloudflare-workers-builds.md")
    expect(runbook).toContain("`aquilla-web-development`")
    expect(runbook).toContain("`aquilla-dev-identity`")
    expect(runbook).toContain("`aquilla-sync-worker-dev`")
    expect(runbook).toContain("Keep all six live Workers disconnected from Git")
    expect(runbook).toContain("Production and development builds and deployments are manual only")
    expect(runbook).toContain("disconnected from every live Worker")
    expect(runbook).toContain("`aquilla-web-preview` is the only Git-connected Worker")
    expect(runbook).not.toContain("Development auto-deployment")

    const helper = readRepoFile("scripts", "cloudflare-build-deploy.mjs")
    expect(helper).toContain("promote: false")
    expect(helper).not.toContain("promote: true")
    expect(existsSync(path.join(REPO_ROOT, "scripts", "ci-build.sh"))).toBe(true)

    const agentPackage = JSON.parse(readRepoFile("agent-worker", "package.json")) as {
      scripts?: Record<string, string>
    }
    expect(agentPackage.scripts?.deploy).toContain("verify-deploy-branch.sh release")
    expect(agentPackage.scripts?.deploy).toContain("--env=production")
    expect(agentPackage.scripts?.["deploy:staging"]).toBeUndefined()
    expect(agentPackage.scripts?.["deploy:development"]).toContain("--env=development")
  })

  // Agent fetch tools check robots.txt on the API host before calling the
  // Agent API. With no Worker on `<apiHost>/robots.txt` the host answered 522,
  // which RFC 9309 says to read as "disallow everything", so agents refused to
  // connect. Every API host must route robots.txt to sync-worker.
  it.each(Object.entries(deploymentManifest.surfaces.sync.environments))(
    "routes %s API-host robots.txt to sync-worker so agents are not blocked",
    (environment, expected) => {
      expect(expected.apiHost).toBeTruthy()
      const robotsRoute = `${expected.apiHost}/robots.txt`
      expect(expected.routes).toContain(robotsRoute)
      const config = readRepoFile("sync-worker", "wrangler.toml")
      expect(environmentSection(config, environment)).toContain(`"${robotsRoute}"`)
    },
  )

  it("keeps every Wrangler environment synchronized with the canonical manifest", () => {
    const configFiles = {
      web: "wrangler.toml",
      identity: "auth-worker/wrangler.toml",
      sync: "sync-worker/wrangler.toml",
    } as const

    for (const [surface, surfaceConfig] of Object.entries(deploymentManifest.surfaces)) {
      const config = readRepoFile(...configFiles[surface as keyof typeof configFiles].split("/"))
      for (const [environment, expected] of Object.entries(surfaceConfig.environments)) {
        const section = environmentSection(config, environment)
        expect(section).toContain(`name = "${expected.worker}"`)
        for (const route of expected.routes) expect(section).toContain(`"${route}"`)
        for (const [name, value] of Object.entries({ ...expected.plainText, ...expected.deploymentOnlyPlainText })) {
          expect(section).toContain(`${name} = "${value}"`)
        }
        for (const [name, id] of Object.entries(expected.hyperdrives)) {
          expect(section).toContain(`binding = "${name}"`)
          expect(section).toContain(`id = "${id}"`)
        }
        for (const [name, bucket] of Object.entries(expected.r2Buckets)) {
          expect(section).toContain(`binding = "${name}"`)
          expect(section).toContain(`bucket_name = "${bucket}"`)
        }
        const requiredBindings: Record<string, string> = {
          ...surfaceConfig.requiredBindings,
          ...(expected.requiredBindings ?? {}),
        }
        for (const [name, type] of Object.entries(requiredBindings)) {
          const declaration = type === "send_email" || type === "durable_object_namespace"
            ? `name = "${name}"`
            : `binding = "${name}"`
          expect(section).toContain(declaration)
        }
      }
    }
  })

  it("binds the dev access list on the development identity Worker only (AQU-2469)", () => {
    const config = readRepoFile("auth-worker", "wrangler.toml")
    expect(environmentSection(config, "development")).toContain('binding = "DEV_ACCESS_LIST"')
    expect(environmentSection(config, "production")).not.toContain("DEV_ACCESS_LIST")
    const identity = deploymentManifest.surfaces.identity
    expect(identity.requiredBindings).not.toHaveProperty("DEV_ACCESS_LIST")
    expect(identity.environments.production).not.toHaveProperty("requiredBindings")
    expect(identity.environments.development.requiredBindings).toEqual({ DEV_ACCESS_LIST: "kv_namespace" })
  })

  it("binds the dev access list on the development sync Worker only", () => {
    // Agent API credentials are validated on sync, never on identity, so sync
    // reads the list itself (sync-worker/src/external/dev-access.ts).
    const config = readRepoFile("sync-worker", "wrangler.toml")
    expect(environmentSection(config, "development")).toContain('binding = "DEV_ACCESS_LIST"')
    expect(environmentSection(config, "production")).not.toContain("DEV_ACCESS_LIST")
    const sync = deploymentManifest.surfaces.sync
    expect(sync.requiredBindings).not.toHaveProperty("DEV_ACCESS_LIST")
    expect(sync.environments.production).not.toHaveProperty("requiredBindings")
    expect(sync.environments.development.requiredBindings).toEqual({ DEV_ACCESS_LIST: "kv_namespace" })
  })

  it("keeps retired staging outside the executable deployment contract", () => {
    for (const file of [
      "wrangler.toml",
      "auth-worker/wrangler.toml",
      "sync-worker/wrangler.toml",
      "agent-worker/wrangler.toml",
    ]) {
      expect(readRepoFile(...file.split("/"))).not.toContain("[env.staging]")
    }

    for (const surface of Object.values(deploymentManifest.surfaces)) {
      expect(surface.environments.staging).toBeUndefined()
    }

    expect(existsSync(path.join(REPO_ROOT, "docs", "STAGING.md"))).toBe(false)
    expect(existsSync(path.join(REPO_ROOT, ".github", "workflows", "staging-neon-refresh.yml")))
      .toBe(false)
  })

  it("keeps the documented environment matrix synchronized with the executable contract", () => {
    const matrix = readRepoFile("docs", "DEPLOYMENT-ENVIRONMENTS.md")

    for (const row of [
      "| Production | `release/YYYY/MM/DD` | `production` | `https://aquilla.app` | `api.aquilla.app` | `aquilla-web` | `aquilla-identity` | `aquilla-sync-worker` | `production` | `aquilla-snapshots` |",
      "| Development | `dev` | `development` | `https://dev.aquilla.app` | `api.dev.aquilla.app` | `aquilla-web-development` | `aquilla-dev-identity` | `aquilla-sync-worker-dev` | `dev` | `aquilla-snapshots-dev` |",
    ]) {
      expect(matrix).toContain(row)
    }

    expect(matrix).toContain("`release/YYYY/MM/DD` -> `production`")
    expect(matrix).toContain("`dev` -> `development`")
    expect(matrix).toContain("Cloudflare Workers Builds owns automatic compile-only pull-request previews")
    expect(matrix).toContain("Live Aquilla deployments require an explicit human/operator action")
    expect(matrix).toContain("All unnamed Wrangler profiles are local-only")
    expect(matrix).toContain("deployment-branch policy")

    expect(readRepoFile("README.md")).toContain("docs/DEPLOYMENT-ENVIRONMENTS.md")
    expect(readRepoFile("docs", "runbooks", "cloudflare-workers-builds.md"))
      .toContain("../DEPLOYMENT-ENVIRONMENTS.md")
    expect(readRepoFile("docs", "README.md")).not.toContain("STAGING.md")
    expect(readRepoFile("AGENTS.md")).not.toContain("deployed by Cloudflare Workers Builds")
    expect(readRepoFile(".agents", "skills", "swarm-orchestration", "SKILL.md"))
      .not.toContain("push to staging")
    expect(readRepoFile("resource-worker", "README.md"))
      .toContain("This Worker has only production and development")
  })

  // AQU-762: dev.aquilla.app ran for weeks with no OPENROUTER_API_KEY on
  // aquilla-dev-identity, so every AI surface 500'd and nothing said where the key
  // was supposed to live. Secrets attach to a Worker NAME and do not copy between
  // environments, so adding a required secret — or a whole environment — without
  // documenting where it must be provisioned is the exact silent regression.
  it("documents where every required Worker secret is provisioned per environment", () => {
    const matrix = readRepoFile("docs", "DEPLOYMENT-ENVIRONMENTS.md")
    const sectionStart = matrix.indexOf("## Worker secrets (per environment)")
    const sectionEnd = matrix.indexOf("## Deployment ownership")
    expect(sectionStart).toBeGreaterThan(-1)
    expect(sectionEnd).toBeGreaterThan(sectionStart)
    const secrets = matrix.slice(sectionStart, sectionEnd)

    // Match each Worker's own table row, not the section as a whole — a secret named
    // anywhere in the prose must not satisfy the environment that actually needs it.
    const rows = secrets.split("\n").filter((line) => line.startsWith("| ") && line.endsWith(" |"))

    for (const surfaceConfig of Object.values(deploymentManifest.surfaces)) {
      for (const expected of Object.values(surfaceConfig.environments)) {
        const row = rows.filter((line) => line.includes(`\`${expected.worker}\``))
        expect(row, `one table row for ${expected.worker}`).toHaveLength(1)
        expect(row[0], `${expected.worker} directory`).toContain(`\`${surfaceConfig.directory}\``)
        const required = [...surfaceConfig.requiredSecrets, ...(expected.requiredSecrets ?? [])]
        for (const name of required) {
          expect(row[0], `${expected.worker} row must list ${name}`).toContain(`\`${name}\``)
        }
      }
    }

    // The provisioning command and the fail-closed deploy check are the two things an
    // operator needs; neither lives anywhere else a human reads.
    expect(secrets).toContain("wrangler secret put")
    expect(secrets).toContain("wrangler secret list")
    expect(secrets).toContain("missing required secret binding")
    // No admin-console fallback exists for the AI key (routes/admin.ts tunes models and
    // budgets only), so the docs must not imply one.
    expect(secrets).toContain("There is no runtime fallback")
    expect(readRepoFile("auth-worker", "src", "routes", "admin.ts"))
      .not.toContain("OPENROUTER_API_KEY")
  })

  it("uses explicit environments and live checks in every local deploy command", () => {
    const rootPackage = JSON.parse(readRepoFile("package.json")) as {
      scripts?: Record<string, string>
    }
    const scripts = rootPackage.scripts ?? {}

    for (const [target, environment, branch] of [
      ["aquilla", "production", "release"],
      ["aquilla:dev", "development", "dev"],
    ] as const) {
      for (const [surface, manifestSurface] of [
        ["spa", "web"],
        ["sync", "sync"],
        ["auth", "identity"],
      ] as const) {
        const command = scripts[`deploy:${target}:${surface}`]
        expect(command).toContain(`bash scripts/verify-deploy-branch.sh ${branch}`)
        expect(command).toContain(`cloudflare-version-deploy.mjs ${manifestSurface} ${environment}`)
        expect(command).toContain(`verify-live-environment.mjs ${environment} --surface=${surface}`)
      }
    }

    expect(scripts["verify:live:production"]).toContain("verify-live-environment.mjs production")
    expect(scripts["verify:live:development"]).toContain("verify-live-environment.mjs development")
    expect(scripts["verify:deployment-artifacts"]).toBe("node scripts/verify-deployment-artifacts.mjs dist")
    expect(scripts["prepare:pages-deployment-artifacts"])
      .toBe("node scripts/verify-deployment-artifacts.mjs dist --pages")
    expect(scripts["verify:live:staging"]).toBeUndefined()
    expect(Object.keys(scripts).some((name) => name.includes(":staging"))).toBe(false)

    expect(scripts["deploy:aquilla:spa"]).toContain("cloudflare-version-deploy.mjs web production")
    expect(scripts["deploy:aquilla:sync"]).toContain("cloudflare-version-deploy.mjs sync production")
    expect(scripts["deploy:aquilla:auth"]).toContain("cloudflare-version-deploy.mjs identity production")

    // AQU-1405: every SPA deploy carries the previous build's hashed chunks
    // forward (and republishes asset-manifest.json) BEFORE upload — otherwise a
    // tab open across the deploy 404s the chunks its index.html names.
    for (const [script, origin] of [
      ["deploy:aquilla:spa", "https://aquilla.app"],
      ["deploy:aquilla:dev:spa", "https://dev.aquilla.app"],
    ] as const) {
      const command = scripts[script]
      expect(command).toContain(`node scripts/retain-previous-assets.mjs dist ${origin}`)
      expect(command.indexOf("retain-previous-assets.mjs"))
        .toBeLessThan(command.indexOf("cloudflare-version-deploy.mjs"))

      // AQU-2985: and the desktop hot bundle's tree is copied aside BEFORE that
      // retention step, so the archive holds the build and not a day of
      // superseded browser chunks the shell can never load. Both SPA chains take
      // the snapshot: the dev chain is the rehearsal for production, and a drift
      // between the two is how this bug came back the first time.
      expect(command).toContain("node scripts/desktop-dist-snapshot.mjs dist dist-desktop")
      expect(command.indexOf("desktop-dist-snapshot.mjs"))
        .toBeLessThan(command.indexOf("retain-previous-assets.mjs"))
      expect(command.indexOf("build:hosted"))
        .toBeLessThan(command.indexOf("desktop-dist-snapshot.mjs"))
    }

    // The publish at the end of deploy:aquilla packages that snapshot, never the
    // deployed dist/ retention has written into.
    const releaseChain = scripts["deploy:aquilla"]
    expect(releaseChain).toContain("tsx scripts/desktop-bundle-publish.ts production --dist dist-desktop")
    expect(releaseChain.indexOf("deploy:aquilla:spa"))
      .toBeLessThan(releaseChain.indexOf("--dist dist-desktop"))
    expect(releaseChain.indexOf("tag-release.sh"))
      .toBeLessThan(releaseChain.indexOf("--dist dist-desktop"))

    // AQU-2940: the sync worker goes out before the identity worker, and the
    // chain stops if it fails. Identity is what moves a project's voices into
    // rows, and the nightly R2 sweep in the sync worker decides which voice
    // clips are still in use. A sweep from before the rows existed would see
    // none for a moved project and delete its clips (docs/decisions/0023).
    for (const script of ["deploy:aquilla:api", "deploy:aquilla:dev:api"] as const) {
      const steps = scripts[script].split(" && ")
      expect(steps).toHaveLength(2)
      expect(steps[0]).toMatch(/^npm run deploy:aquilla(:dev)?:sync$/)
      expect(steps[1]).toMatch(/^npm run deploy:aquilla(:dev)?:auth$/)
    }

    for (const brand of ["codex", "honeycomb", "context"]) {
      const command = scripts[`deploy:${brand}`]
      expect(command).toContain("pnpm run prepare:pages-deployment-artifacts")
      expect(command.indexOf("prepare:pages-deployment-artifacts"))
        .toBeLessThan(command.indexOf("wrangler pages deploy dist"))
    }

    const workersWorkflow = readRepoFile(".github", "workflows", "deploy-workers.yml")
    expect(workersWorkflow).toContain("pnpm run deploy:aquilla:dev:spa")
    expect(workersWorkflow).toContain("pnpm run deploy:aquilla:dev:sync")
    expect(workersWorkflow).toContain("pnpm run deploy:aquilla:dev:auth")
    expect(workersWorkflow).not.toContain("staging")
    const webWorkflow = readRepoFile(".github", "workflows", "ci.yml")
    expect(webWorkflow).not.toContain("node scripts/cloudflare-version-deploy.mjs web")
  })

  it("keeps Workers Builds and manual CI on explicit environments", () => {
    const workflow = readRepoFile(".github", "workflows", "ci.yml")
    const liveDeployer = readRepoFile("scripts", "cloudflare-version-deploy.mjs")
    const workersBuild = readRepoFile("scripts", "cloudflare-build-deploy.mjs")
    const workersBuildScript = readRepoFile("scripts", "ci-build.sh")
    const buildJobStart = workflow.indexOf("  build:")
    const buildJobHeader = workflow.slice(
      buildJobStart,
      workflow.indexOf("    steps:", buildJobStart),
    )

    expect(workflow).toContain("bash scripts/verify-dist-host.sh \"${{ needs.target.outputs.api_host }}\"")
    expect(workflow).toContain("node scripts/verify-deployment-artifacts.mjs dist")
    expect(workflow).toContain("include-hidden-files: true")
    expect(workflow).toContain("run: bash scripts/resolve-deployment-target.sh")
    expect(workflow).not.toContain("node scripts/cloudflare-version-deploy.mjs web")
    expect(workflow).not.toContain("\n  preview:")
    expect(workflow).not.toContain("CLOUDFLARE_API_TOKEN: ${{ secrets.")
    expect(workflow).not.toContain("\n      deployments: write")
    expect(buildJobHeader).toContain("env:")
    expect(buildJobHeader).toContain("VITE_SYNC_WORKER_HOST:")
    expect(buildJobHeader).toContain("VITE_AUTH_BASE:")
    expect(buildJobHeader).toContain("VITE_CHAT_BASE:")
    expect(workflow.match(/VITE_AUTH_BASE:/g)).toHaveLength(1)
    expect(liveDeployer).toContain("if (surface === \"web\") verifyArtifacts(join(expectation.directory, \"dist\"))")
    expect(workersBuild).toContain("normalizedBranch === \"main\" ? \"production\" : \"development\"")
    expect(workersBuild).toContain("promote: false")
    expect(workersBuildScript).not.toContain("api.aquilla.app")
    expect(workersBuildScript).toContain("pnpm run typecheck")
    expect(readRepoFile("scripts", "cloudflare-stack-preview.mjs")).toContain('verify(join(cwd, "dist"))')
  })

  it("compiles Cloudflare previews without running validation suites", () => {
    const rootPackage = JSON.parse(readRepoFile("package.json")) as {
      scripts: Record<string, string>
    }
    const build = readRepoFile("scripts", "ci-build.sh")
    expect(rootPackage.scripts["build:workers-build"])
      .toBe("bash scripts/ci-build.sh")
    expect(rootPackage.scripts["build:compile"]).toBe("pnpm run typecheck && vite build")
    expect(build).toContain("pnpm run typecheck")
    // esbuild bundles the Workers without type-checking them.
    expect(build).toContain("pnpm --dir auth-worker run type-check")
    expect(build).toContain("pnpm --dir sync-worker run type-check")
    expect(build).not.toMatch(/pnpm (?:test|lint|run build\n)/)
    expect(build).not.toMatch(/scan:secrets|idml:gate|neon:check/)
    const hook = readRepoFile(".husky", "pre-push")
    expect(hook).toContain("pnpm run scan:secrets")
    expect(hook).toContain("pnpm run test:e2e:affected")
    expect(hook).not.toMatch(/pnpm (?:test$|run check:push|run test:e2e:smoke)/m)
  })

  it("type-checks every build with an explicit heap the build machines can back", () => {
    // The app project needs about 4.8 GB of heap when GC is not squeezed, and
    // Node's default ceiling is about 4 GB at best, so a bare `tsc -b` passes
    // only while the collector keeps up: on 2026-11-26 one 175 MB JSON import
    // ended it with "JavaScript heap out of memory". A red type-check fails the
    // Cloudflare preview of every PR, the dev deploy and release-verify alike,
    // so all of them go through the one script that sets the ceiling.
    const { scripts } = JSON.parse(readRepoFile("package.json")) as {
      scripts: Record<string, string>
    }
    const heap = /^node --max-old-space-size=(\d+) node_modules\/typescript\/bin\/tsc -b$/
      .exec(scripts.typecheck)
    expect(heap, "typecheck must run tsc -b under an explicit heap").not.toBeNull()
    const heapMb = Number(heap![1])
    // Above the 4.8 GB the app project uses today, and at least 1 GiB under the
    // smallest machines that run it: the 7 GB macOS runners (tauri-*.yml) and
    // the 8 GB Workers Builds container.
    expect(heapMb).toBeGreaterThanOrEqual(5120)
    expect(heapMb).toBeLessThanOrEqual(6144)
    const bare = Object.entries(scripts)
      .filter(([name, command]) => name !== "typecheck" && /\btsc -b\b/.test(command))
      .map(([name]) => name)
    expect(bare, "use `pnpm run typecheck` instead of a bare `tsc -b`").toEqual([])
    for (const name of ["build", "build:compile", "build:codex", "build:honeycomb", "build:context"]) {
      expect(scripts[name], name).toContain("pnpm run typecheck && ")
    }
    const ci = readRepoFile(".github", "workflows", "ci.yml")
    expect(ci, "ci.yml").toContain("run: pnpm run typecheck --noEmit")
    expect(ci, "ci.yml").not.toMatch(/run: npx tsc -b/)
    // release-verify is the build since 2026-11-27, and the `build` script
    // (checked above) type-checks through `pnpm run typecheck`.
    const verify = readRepoFile(".github", "workflows", "release-verify.yml")
    expect(verify, "release-verify.yml").toContain("run: pnpm run build")
    expect(verify, "release-verify.yml").not.toMatch(/run: npx tsc -b/)
  })

  it("keeps all live deployments off automatic push triggers", () => {
    const ciWorkflow = readRepoFile(".github", "workflows", "ci.yml")
    const workerWorkflow = readRepoFile(".github", "workflows", "deploy-workers.yml")
    const ciTriggers = ciWorkflow.slice(
      ciWorkflow.indexOf("\non:"),
      ciWorkflow.indexOf("\nconcurrency:"),
    )
    const workerTriggers = workerWorkflow.slice(
      workerWorkflow.indexOf("\non:"),
      workerWorkflow.indexOf("\npermissions:"),
    )

    expect(ciWorkflow).not.toContain("cloudflare-version-deploy.mjs")
    expect(ciTriggers).not.toContain("push:")
    expect(ciTriggers).toContain("pull_request:")
    expect(ciTriggers).toContain("workflow_dispatch:")
    expect(workerTriggers).not.toContain("push:")
    expect(workerTriggers).toContain("workflow_dispatch:")
  })

  it("runs the test gate on pull requests into dev and keeps dispatch", () => {
    const workflow = readRepoFile(".github", "workflows", "ci.yml")
    const triggers = workflow.slice(workflow.indexOf("\non:"), workflow.indexOf("\nconcurrency:"))

    expect(triggers).toContain("pull_request:")
    expect(triggers).toContain("branches: [dev]")
    expect(triggers).not.toContain("paths-ignore")
    expect(triggers).not.toContain("paths:")
    expect(triggers).not.toContain("push:")
    expect(triggers).toContain("workflow_dispatch:")
    expect(workflow).toContain("Reporting success so a path-filter skip cannot block branch protection.")
    expect(workflow).toContain("if: github.event_name == 'workflow_dispatch'")
    expect(workflow).toContain("pnpm test:idml")
  })

  it("fails worker-suite change detection open for shared deployment inputs", () => {
    const workflow = readRepoFile(".github", "workflows", "ci.yml")
    const changesJob = workflow.slice(workflow.indexOf("  changes:"), workflow.indexOf("  lint:"))

    expect(changesJob).toContain("No usable diff base; running every worker suite")
    expect(changesJob).toContain("node scripts/resolve-worker-test-scope.mjs --all")
    expect(changesJob).toContain("node scripts/resolve-worker-test-scope.mjs")
  })

  // AQU-682 / AQU-1157: the Neon migration guard covered the Workers only, so a
  // dev deploy whose schema-guard failed still published the SPA —
  // dev.aquilla.app served new front-end code against old Workers and an
  // un-migrated database (2026-09-03, 14:26-14:32). A deployment is one unit:
  // if the target schema is behind, NOTHING publishes, web included.
  it("blocks every deploy surface — web included — on the target Neon schema guard", () => {
    const scripts = (JSON.parse(readRepoFile("package.json")) as {
      scripts?: Record<string, string>
    }).scripts ?? {}

    for (const [script, guard] of [
      ["deploy:aquilla:spa", "npm run neon:status:prod"],
      ["deploy:aquilla:sync", "npm run neon:status:prod"],
      ["deploy:aquilla:auth", "npm run neon:status:prod"],
      ["deploy:aquilla:dev:spa", "npm run neon:status:dev"],
      ["deploy:aquilla:dev:sync", "npm run neon:status:dev"],
      ["deploy:aquilla:dev:auth", "npm run neon:status:dev"],
    ] as const) {
      const command = scripts[script]
      expect(command).toContain(guard)
      // The guard is read-only and runs before anything is built or uploaded.
      expect(command.indexOf(guard)).toBeLessThan(command.indexOf("cloudflare-version-deploy.mjs"))
      expect(command).not.toContain("neon:apply")
    }

    for (const command of Object.values(scripts).filter((value) => value.includes("deploy:aquilla"))) {
      expect(command).not.toContain("neon:apply")
    }

    const workflow = readRepoFile(".github", "workflows", "deploy-workers.yml")
    const jobStart = (name: string) => {
      const index = workflow.indexOf(`\n  ${name}:\n`)
      expect(index).toBeGreaterThan(-1)
      return index
    }
    const job = (name: string, next: string) =>
      workflow.slice(jobStart(name), jobStart(next))

    // schema-guard runs for every selectable surface, not just the Workers.
    const guardJob = job("schema-guard", "web")
    for (const surface of ["web", "sync", "auth"]) {
      expect(guardJob).toContain(`needs.detect.outputs.${surface} == 'true'`)
    }
    expect(guardJob).not.toContain("neon:apply")

    // ...and every deploy job waits on it and skips when it did not pass.
    for (const [name, next] of [
      ["web", "sync-worker"],
      ["sync-worker", "auth-worker"],
    ] as const) {
      const deployJob = job(name, next)
      expect(deployJob).toContain("needs: [target, detect, schema-guard]")
      expect(deployJob).toContain("!failure() && !cancelled()")
    }
    const authJob = workflow.slice(jobStart("auth-worker"))
    expect(authJob).toContain("needs: [target, detect, schema-guard]")
    expect(authJob).toContain("!failure() && !cancelled()")

    // AQU-1539: EVERY deploy step must carry the credentials its own in-script
    // guard reads, or the guard fails closed in CI for the wrong reason — a
    // missing-credential error instead of a pending-migration report. The two
    // Worker steps carried only the Cloudflare secrets, so `web` published the
    // SPA while `sync-worker`/`auth-worker` died before uploading anything:
    // the same partial deployment AQU-682/AQU-1157 closed, from the other side.
    // The job list is derived from the workflow, so a new deploy surface is
    // covered the moment it is added.
    const deploySteps = workflowJobs(workflow).flatMap((deployJob) =>
      workflowSteps(deployJob.body)
        .filter((step) => /run:[\s\S]*deploy:aquilla/.test(step))
        .map((step) => ({ job: deployJob.name, step })),
    )
    expect(deploySteps.map((entry) => entry.job)).toEqual(["web", "sync-worker", "auth-worker"])
    for (const { job: jobName, step } of deploySteps) {
      for (const secret of [
        "NEON_PG_HOST",
        "NEON_PG_DB",
        "NEON_PG_ROLE",
        "NEON_PG_PASSWORD",
        "NEON_API_KEY",
        "NEON_DEV_PG_HOST",
        "NEON_DEV_PG_DB",
        "NEON_DEV_PG_ROLE",
        "NEON_DEV_PG_PASSWORD",
      ]) {
        expect(step, `${jobName} deploy step is missing ${secret}`).toContain(`${secret}:`)
      }
      // Both targets are reachable from one step, so both credential sets are
      // required regardless of which branch the operator dispatched from.
      expect(step).toContain("deploy:aquilla")
      expect(step).not.toContain("neon:apply")
    }

    // The operator-facing order is written down where deploys are run from.
    const matrix = readRepoFile("docs", "DEPLOYMENT-ENVIRONMENTS.md")
    expect(matrix).toContain("**Migrate first, then deploy.**")
    expect(matrix).toContain("Every surface — web, identity and sync alike — runs the target")
  })

  it("installs root and worker dependencies before deployable worker checks", () => {
    const workflow = readRepoFile(".github", "workflows", "deploy-workers.yml")

    for (const [worker, nextWorker] of [
      ["sync-worker", "auth-worker"],
      ["auth-worker", null],
    ] as const) {
      const jobStart = workflow.indexOf(`  ${worker}:`)
      const nextJob = nextWorker === null ? -1 : workflow.indexOf(`\n  ${nextWorker}:`, jobStart)
      const job = workflow.slice(jobStart, nextJob === -1 ? undefined : nextJob)
      expect(job.match(/run: pnpm install --frozen-lockfile/g)).toHaveLength(2)
      expect(job).toContain(`working-directory: ${worker}`)
    }
  })

  it("installs Chromium before running IDML browser conformance in CI", () => {
    const workflow = readRepoFile(".github", "workflows", "ci.yml")
    const installBrowser = workflow.indexOf("uses: ./.github/actions/playwright-chromium")
    const runIdmlTests = workflow.indexOf("pnpm test:idml")

    expect(installBrowser).toBeGreaterThan(-1)
    expect(runIdmlTests).toBeGreaterThan(installBrowser)

    // The shared action caches the browser and installs Chromium's system
    // libraries only when it cannot start without them (apt is the slow step).
    const action = readRepoFile(".github", "actions", "playwright-chromium", "action.yml")
    expect(action).toContain("pnpm exec playwright install chromium")
    expect(action).toContain("pnpm exec playwright install-deps chromium")
  })
})

// AQU-854: Aquilla telemetry moved from PostHog US Cloud to PostHog EU Cloud.
// The region is encoded in the ingest hostname, so there is no runtime signal
// that it is wrong — a single producer left on `us.i.posthog.com` keeps
// shipping browser analytics, session replays and worker error logs into a US
// processor, silently and indefinitely. The only durable guard is that no live
// config or producer default can name a US host at all, and that the deploy
// config states the EU host explicitly rather than leaning on the code
// default. The retired US *project token* must also not survive the cutover:
// posting it to an EU endpoint would authenticate against nothing while still
// putting the old credential on the wire.
describe("PostHog EU region contract (AQU-854)", () => {
  // The live config + every producer of a PostHog host. Vendored third-party
  // docs under .claude/skills and .agents/skills are excluded on purpose:
  // they are upstream PostHog samples, not Aquilla configuration.
  const LIVE_POSTHOG_FILES = [
    ["src", "lib", "posthog.ts"],
    ["src", "lib", "posthog-host.ts"],
    ["auth-worker", "src", "posthog-logs.ts"],
    ["sync-worker", "src", "posthog-logs.ts"],
    ["agent-worker", "src", "posthog-logs.ts"],
    ["auth-worker", "src", "types.ts"],
    ["agent-worker", "src", "types.ts"],
    ["auth-worker", "wrangler.toml"],
    ["sync-worker", "wrangler.toml"],
    ["agent-worker", "wrangler.toml"],
    ["config", "cloudflare-deployments.json"],
    ["config", "posthog.json"],
    ["scripts", "hosted-posthog.mjs"],
    [".env.example"],
    ["auth-worker", ".dev.vars.example"],
    ["sync-worker", ".dev.vars.example"],
    ["scripts", "posthog-ops-setup.mjs"],
  ] as const

  // Assembled rather than written out so this guard does not itself reintroduce
  // the retired token as a grep-able literal.
  const RETIRED_US_PROJECT_TOKEN = ["phc", "oTksJRNEdLEaLD4wmdd2XcR4xaR4n52eA5VGDytW55Ln"].join("_")

  it.each(LIVE_POSTHOG_FILES.map((segments) => [path.join(...segments), segments] as const))(
    "%s names no US PostHog host",
    (_label, segments) => {
      const contents = readRepoFile(...segments)

      expect(contents).not.toContain("us.i.posthog.com")
      expect(contents).not.toContain("us.posthog.com")
    },
  )

  it.each(LIVE_POSTHOG_FILES.map((segments) => [path.join(...segments), segments] as const))(
    "%s does not carry the retired US project token",
    (_label, segments) => {
      expect(readRepoFile(...segments)).not.toContain(RETIRED_US_PROJECT_TOKEN)
    },
  )

  it.each([
    ["auth-worker", "identity"],
    ["sync-worker", "sync"],
    ["agent-worker", "agent sandbox"],
  ])("%s declares the EU ingest host alongside every POSTHOG_KEY it sets", (directory) => {
    const config = readRepoFile(directory, "wrangler.toml")
    const hostDeclarations = config.match(/^POSTHOG_HOST = "https:\/\/eu\.i\.posthog\.com"$/gm) ?? []
    const keyDeclarations = config.match(/^POSTHOG_KEY = /gm) ?? []

    // Every [vars] / [env.*.vars] block that configures a key also pins the
    // region, so no deployable profile falls back to the code default.
    expect(keyDeclarations.length).toBeGreaterThan(0)
    expect(hostDeclarations).toHaveLength(keyDeclarations.length)
  })

  it.each([
    ["src/lib/posthog-host.ts", ["src", "lib", "posthog-host.ts"]],
    ["auth-worker/src/posthog-logs.ts", ["auth-worker", "src", "posthog-logs.ts"]],
    ["sync-worker/src/posthog-logs.ts", ["sync-worker", "src", "posthog-logs.ts"]],
    ["agent-worker/src/posthog-logs.ts", ["agent-worker", "src", "posthog-logs.ts"]],
  ] as const)("%s defaults its ingest host to EU in code", (_label, segments) => {
    expect(readRepoFile(...segments)).toContain(
      'POSTHOG_EU_INGEST_HOST = "https://eu.i.posthog.com"',
    )
  })

  it("documents the EU host in the SPA and worker env examples", () => {
    expect(readRepoFile(".env.example")).toContain("VITE_POSTHOG_HOST=https://eu.i.posthog.com")
    for (const directory of ["auth-worker", "sync-worker"]) {
      expect(readRepoFile(directory, ".dev.vars.example")).toContain(
        'POSTHOG_HOST="https://eu.i.posthog.com"',
      )
    }
  })

  it("pins the verified EU token in the deployment manifest without pinning the host", () => {
    // The manifest must not restore the old blank key on the next deploy.
    // The plainText check above also compares it with the real wrangler section.
    expect(deploymentManifest.surfaces.sync.environments.production.plainText.POSTHOG_KEY)
      .toBe(hostedPosthog.projectToken)

    // POSTHOG_HOST is deliberately NOT manifest-pinned. auth-worker's
    // environment-guard turns every identity plainText key into a hard runtime
    // requirement — an unset one makes the Worker answer 503 — so pinning a
    // telemetry variable there would couple identity availability to
    // telemetry configuration. The region is enforced on the wrangler
    // profiles themselves by the per-worker check above, which also covers
    // agent-worker (absent from this manifest entirely).
    for (const surface of ["identity", "sync"]) {
      expect(
        deploymentManifest.surfaces[surface].environments.production.plainText,
      ).not.toHaveProperty("POSTHOG_HOST")
    }
  })

  it("points the one-off ops script at the EU control plane with a per-run project id", () => {
    const script = readRepoFile("scripts", "posthog-ops-setup.mjs")

    expect(script).toContain('const HOST = "https://eu.posthog.com"')
    // The US project's numeric id is meaningless on the EU control plane, so it
    // must not be baked in — that would silently target the retired project.
    expect(script).toContain("process.env.POSTHOG_PROJECT_ID")
    expect(script).not.toContain("401628")
  })
})
