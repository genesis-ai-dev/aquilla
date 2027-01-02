import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { describe, expect, it, vi } from "vitest"
import { workersBuildPreviewAlias } from "./cloudflare-pr-preview.mjs"
import { deployStackPreview, previewConfig, previewOrigin, PREVIEW_WORKERS } from "./cloudflare-stack-preview.mjs"
import { hostedPosthog } from "./hosted-posthog.mjs"

const env = { WORKERS_CI: "1", WORKERS_CI_BRANCH: "feature/example", WORKERS_CI_COMMIT_SHA: "abc123", WRANGLER_CI_OVERRIDE_NAME: "aquilla-web-preview" }

const previewName = workersBuildPreviewAlias(env.WORKERS_CI_BRANCH)
const authOrigin = `https://${previewName}-aquilla-auth-preview.blue-darkness-7674.workers.dev`
const syncOrigin = `https://${previewName}-aquilla-sync-preview.blue-darkness-7674.workers.dev`

describe("full-stack Cloudflare previews", () => {
  it("connects Wrangler output to the frontend build and backend callbacks", async ({ onTestFinished }) => {
    const outputDirectory = mkdtempSync(join(tmpdir(), "preview-ci-output-"))
    onTestFinished(() => rmSync(outputDirectory, { recursive: true, force: true }))
    const configs: Array<{ surface: string; config: any }> = []
    const run = vi.fn(async (_command: string, args: string[], options: any) => {
      if (args.includes("base-config")) {
        const config = JSON.parse(readFileSync(args[args.indexOf("--config") + 1], "utf8"))
        expect(options.env.WRANGLER_CI_OVERRIDE_NAME).toBe(config.name)
        return { stdout: JSON.stringify(["SECRET_KEY", "SYNC_SECRET_KEY", "ADMIN_SECRET", "OPENROUTER_API_KEY"].map((name) => ({ name, type: "secret_text" }))) }
      }
      if (args[1] === "vite") {
        expect(options.env.VITE_AUTH_BASE).toBe(`${authOrigin}/identity`)
        expect(options.env.VITE_CHAT_BASE).toBe(`${authOrigin}/chat`)
        expect(options.env.VITE_SYNC_WORKER_HOST).toBe(`${new URL(syncOrigin).host}/sync`)
        expect(options.env.VITE_POSTHOG_KEY).toBe(hostedPosthog.projectToken)
        expect(options.env.VITE_POSTHOG_HOST).toBe(hostedPosthog.ingestHost)
        return { stdout: "" }
      }
      expect(args.slice(0, 3)).toEqual(["exec", "wrangler", "preview"])
      const config = JSON.parse(readFileSync(args[args.indexOf("--config") + 1], "utf8"))
      const surface = Object.keys(PREVIEW_WORKERS).find((key) => PREVIEW_WORKERS[key] === config.name)!
      expect(options.env.WRANGLER_CI_OVERRIDE_NAME).toBe(config.name)
      configs.push({ surface, config })
      writeFileSync(options.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify({
        type: "preview", preview_slug: previewName,
        preview_name: args[args.indexOf("--name") + 1],
        deployment_id: "deployment-123",
        preview_urls: [`https://${previewName}-${config.name}.blue-darkness-7674.workers.dev`],
      }) + "\n")
      return { stdout: "" }
    })
    const notify = vi.fn(async () => {
      expect(configs.map(({ surface }) => surface)).toEqual(["auth", "sync", "web", "auth", "sync"])
    })
    const verify = vi.fn()
    const result = await deployStackPreview({ cwd: "/tmp/preview-contract-fixture", env: { ...env, WRANGLER_OUTPUT_FILE_DIRECTORY: outputDirectory }, run, verify, notify })
    expect(configs.map(({ surface }) => surface)).toEqual(["auth", "sync", "web", "auth", "sync"])
    expect(configs[0].config.previews.vars.SYNC_WORKER_URL).toBe("https://preview-not-ready.invalid")
    for (const { config } of configs.filter(({ surface }) => surface !== "web")) {
      expect(config.previews.vars).toMatchObject({
        POSTHOG_KEY: hostedPosthog.projectToken,
        POSTHOG_HOST: hostedPosthog.ingestHost,
      })
    }
    expect(configs[3].config.previews.vars).toMatchObject({
      BASE_URL: result.urls.web, SYNC_WORKER_URL: `${result.urls.sync}/sync`,
    })
    expect(configs[4].config.previews.vars).toMatchObject({
      BASE_URL: result.urls.web, AUTH_WORKER_URL: `${result.urls.auth}/identity`,
    })
    expect(JSON.parse(readFileSync(join(outputDirectory, "wrangler-output-aquilla-preview.json"), "utf8"))).toMatchObject({
      type: "preview", worker_name: PREVIEW_WORKERS.web, preview_urls: [result.urls.web],
    })
    expect(notify).toHaveBeenCalledWith({ env: { ...env, WRANGLER_OUTPUT_FILE_DIRECTORY: outputDirectory }, urls: result.urls })
    expect(verify).toHaveBeenCalledWith("/tmp/preview-contract-fixture/dist")
    expect(run.mock.calls.filter(([, args]) => args[1] === "vite")).toHaveLength(1)
  })

  it.each(["auth", "sync"])("keeps %s previews on development storage with no live routes or dev auth bypass", (surface) => {
    const config = previewConfig(surface, { cwd: "/repo" })
    expect(config.previews.hyperdrive).toEqual([{ binding: "HYPERDRIVE", id: "53581197ff7a4202a5ed0ef08537d4a6" }])
    expect(config.previews.r2_buckets).toEqual([{ binding: "SNAPSHOTS", bucket_name: "aquilla-snapshots-dev" }])
    expect(config).not.toHaveProperty("routes")
    expect(config).not.toHaveProperty("triggers")
    expect(config).not.toHaveProperty("build")
    expect(config.previews.vars).not.toHaveProperty("WRANGLER_LOCAL")
    expect(config.previews.vars).not.toHaveProperty("ALLOW_UNAUTHENTICATED")
    expect(JSON.stringify(config)).not.toContain("api.aquilla.app")
  })

  it("binds the shared dev access list to auth and sync previews, never web", () => {
    const auth = previewConfig("auth", { cwd: "/repo" })
    const bindings = auth.previews.kv_namespaces ?? []
    expect(bindings).toEqual([{ binding: "DEV_ACCESS_LIST", id: "9763251a3c84471bac48032d44bf3ea8" }])
    const toml = readFileSync(join(import.meta.dirname, "..", "auth-worker", "wrangler.toml"), "utf8")
    expect(toml).toContain(`binding = "DEV_ACCESS_LIST"\nid = "${bindings[0].id}"`)
    // Sync validates Agent API credentials itself, so it reads the same list.
    expect(previewConfig("sync", { cwd: "/repo" }).previews.kv_namespaces).toEqual(bindings)
    const syncToml = readFileSync(join(import.meta.dirname, "..", "sync-worker", "wrangler.toml"), "utf8")
    expect(syncToml).toContain(`binding = "DEV_ACCESS_LIST"\nid = "${bindings[0].id}"`)
    expect(previewConfig("web", { cwd: "/repo" }).previews).not.toHaveProperty("kv_namespaces")
    expect(auth.previews.vars?.ADMIN_REQUIRE_ELEVATION).toBe("true")
  })

  // AQU-1353: the QA bots could not walk /admin at all, because a preview named
  // no platform admin — every claim about an admin surface came back NOT CHECKED.
  // The fixture that fixed that is also the one thing in this config that hands
  // out cross-tenant read access, so pin its whole shape here.
  it("grants preview platform admin to the QA fixture only, with the step-up gate still on", () => {
    const vars = previewConfig("auth", { cwd: "/repo" }).previews.vars ?? {}
    expect(vars.ADMIN_EMAILS).toBe("qa-admin@local.test")
    // One address, not a list: a second entry is how an operator account would
    // sneak onto a preview.
    expect((vars.ADMIN_EMAILS ?? "").split(",")).toHaveLength(1)
    // Elevation is NOT relaxed for the bots. adminElevationRequired() is
    // `ADMIN_REQUIRE_ELEVATION === "true" && WRANGLER_LOCAL !== "1"`, so both
    // halves have to hold for the real gate to run on a preview.
    expect(vars.ADMIN_REQUIRE_ELEVATION).toBe("true")
    expect(vars).not.toHaveProperty("WRANGLER_LOCAL")
    // Nothing admin-shaped leaks onto the sync preview, which has no such routes.
    expect(previewConfig("sync", { cwd: "/repo" }).previews.vars).not.toHaveProperty("ADMIN_EMAILS")
  })

  it("never names a live operator address in the preview admin allowlist", () => {
    // The live allowlists live in auth-worker/wrangler.toml (top-level [vars]
    // plus every [env.*.vars]). A preview must not share an address with any of
    // them: a preview admin who is also an operator would make this config a
    // path to real credentials rather than a QA fixture.
    const toml = readFileSync(join(import.meta.dirname, "..", "auth-worker", "wrangler.toml"), "utf8")
    const operators = [...toml.matchAll(/^ADMIN_EMAILS\s*=\s*"([^"]*)"/gm)]
      .flatMap(([, value]) => value.split(","))
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0)
    expect(operators.length).toBeGreaterThan(0)
    const preview = (previewConfig("auth", { cwd: "/repo" }).previews.vars ?? {}).ADMIN_EMAILS
    expect(preview).toBeTruthy()
    expect(operators).not.toContain(preview.toLowerCase())
  })

  it.each(["auth", "sync"])("runs %s previews behind the lane wall, like the development Worker whose rows they read", (surface) => {
    // Unset, every member sees every lane and a lane-scoped change cannot be
    // walked on its preview. Read from wrangler so the two cannot drift apart.
    const wrangler = readFileSync(join(import.meta.dirname, "..", `${surface}-worker`, "wrangler.toml"), "utf8")
    const start = wrangler.indexOf("\n[env.development.vars]\n")
    expect(start).toBeGreaterThan(-1)
    const end = wrangler.indexOf("\n[", start + 1)
    const wall = /^LANE_READ_WALL = "(.*)"$/m.exec(wrangler.slice(start, end === -1 ? undefined : end))?.[1]
    expect(wall).toBe("1")
    expect(previewConfig(surface, { cwd: "/repo" }).previews.vars?.LANE_READ_WALL).toBe(wall)
  })

  it("keeps auth previews free of a Durable Object, so they still get a preview URL", () => {
    // AQU-1845: auth-worker declares the ContextualRunDriver DO in every real
    // environment, but Cloudflare generates no preview URL for a Worker that
    // implements one — and previewOrigin treats a missing URL as fatal, so
    // adding it here would risk the whole PR preview stack. The cost, noted in
    // docs/DEPLOYMENT-ENVIRONMENTS.md, is that a preview runs the in-request
    // fallback driver and cannot be used to walk "the run outlives the tab".
    const config = previewConfig("auth", { cwd: "/repo" })
    expect(config.previews).not.toHaveProperty("durable_objects")
    expect(config).not.toHaveProperty("migrations")
  })

  it("preserves the sync Durable Object migration history", () => {
    const config = previewConfig("sync", { cwd: "/repo" })
    expect(config.previews.durable_objects?.bindings).toEqual([
      { name: "ProjectSync", class_name: "ProjectSync" },
      { name: "DriveFolderPoller", class_name: "DriveFolderPoller" },
    ])
    // Appended, never rewritten: a changed earlier tag fails the deploy.
    expect(config.migrations).toEqual([
      { tag: "v1", new_sqlite_classes: ["FileSync"] },
      { tag: "v2", new_sqlite_classes: ["ProjectSync"] },
      { tag: "v3", new_sqlite_classes: ["DriveFolderPoller"] },
    ])
  })

  it("stops before deploying anything without Cloudflare commit metadata", async () => {
    const run = vi.fn()
    await expect(deployStackPreview({ env: {}, run })).rejects.toThrow("WORKERS_CI=1")
    expect(run).not.toHaveBeenCalled()
  })

  it("does not publish a frontend after a failed backend deployment", async () => {
    const secrets = { stdout: JSON.stringify(["SECRET_KEY", "SYNC_SECRET_KEY", "ADMIN_SECRET", "OPENROUTER_API_KEY"].map((name) => ({ name }))) }
    const run = vi.fn().mockResolvedValueOnce(secrets).mockResolvedValueOnce(secrets)
      .mockRejectedValue(new Error("backend upload failed"))
    await expect(deployStackPreview({ env, run })).rejects.toThrow("backend upload failed")
    expect(run).toHaveBeenCalledTimes(3)
  })

  it("sweeps stale previews after the secret check and before the first upload; a sweep failure never blocks the deploy", async () => {
    const secrets = { stdout: JSON.stringify(["SECRET_KEY", "SYNC_SECRET_KEY", "ADMIN_SECRET", "OPENROUTER_API_KEY"].map((name) => ({ name }))) }
    const order: string[] = []
    const run = vi.fn(async (_command: string, args: string[]) => {
      order.push(args.includes("base-config") ? "secrets" : "upload")
      if (args.includes("base-config")) return secrets
      throw new Error("backend upload failed")
    })
    const cleanup = vi.fn(async () => {
      order.push("sweep")
      throw new Error("sweep exploded")
    })
    await expect(deployStackPreview({ env, run, cleanup })).rejects.toThrow("backend upload failed")
    expect(order).toEqual(["secrets", "secrets", "sweep", "upload"])
    expect(cleanup).toHaveBeenCalledWith(expect.objectContaining({
      env, currentAlias: previewName, workers: [PREVIEW_WORKERS.sync, PREVIEW_WORKERS.auth, PREVIEW_WORKERS.web],
    }))
  })

  it("does not sweep when the secret check already failed", async () => {
    const run = vi.fn().mockResolvedValue({ stdout: "[]" })
    const cleanup = vi.fn()
    await expect(deployStackPreview({ env, run, cleanup })).rejects.toThrow("Previews Base is missing")
    expect(cleanup).not.toHaveBeenCalled()
  })

  it("refuses to deploy an auth preview without the platform OpenRouter key", async () => {
    // Without it hosted chat and transcription 503 on every preview (AQU-1500).
    const secrets = { stdout: JSON.stringify(["SECRET_KEY", "SYNC_SECRET_KEY", "ADMIN_SECRET"].map((name) => ({ name }))) }
    const run = vi.fn().mockResolvedValue(secrets)
    await expect(deployStackPreview({ env, run })).rejects.toThrow(`${PREVIEW_WORKERS.auth} Previews Base is missing: OPENROUTER_API_KEY`)
  })

  it("refuses to deploy a stack without its signing secrets", async () => {
    const run = vi.fn().mockResolvedValue({ stdout: "[]" })
    await expect(deployStackPreview({ env, run })).rejects.toThrow("Previews Base is missing")
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0][1]).toContain("base-config")
  })

  it("rejects missing URLs and mismatched Worker identities", () => {
    const entry = { worker_name: PREVIEW_WORKERS.auth, preview_name: "test", preview_slug: "test", deployment_id: "123", preview_urls: [] }
    expect(() => previewOrigin(entry, "auth", "test")).toThrow("Enable Preview")
    expect(() => previewOrigin(entry, "sync", "test")).toThrow("identity")
    expect(() => previewOrigin({ ...entry, preview_urls: ["https://api.aquilla.app"] }, "auth", "test")).toThrow("URL")
  })
})

it("isolates AQU-2631's unmerged security schema without changing other previews",()=>{
 const branch="aqu-2631-protect-login-methods-with-optional-authenticator"
 for(const surface of ["auth","sync"]){
  expect(previewConfig(surface,{cwd:"/tmp",branch}).previews.hyperdrive?.[0].id).toBe("b6fb7d3234d246758021a1cafa226050")
  expect(previewConfig(surface,{cwd:"/tmp",branch:"another-ticket"}).previews.hyperdrive?.[0].id).toBe("53581197ff7a4202a5ed0ef08537d4a6")
 }
})
