import { EventEmitter } from "node:events"
import { writeFileSync } from "node:fs"
import { spawn } from "node:child_process"
import path from "node:path"
// The real process: the root vitest config's `process` global is a browser
// shim with no stderr to spy on.
import process from "node:process"
import { describe, expect, it, vi } from "vitest"
import {
  deploymentVersionTag,
  parseWranglerOutput,
  runVerifiedDeployment,
  versionPreviewOrigin,
} from "./cloudflare-version-deploy.mjs"

const WEB_VERSION_ID = "a66aa4e6-55ec-4ee3-9c44-af741fe2b0eb"
const WEB_PREVIEW_ORIGIN = "https://a66aa4e6-aquilla-web.blue-darkness-7674.workers.dev"

describe("verified Cloudflare version deployment", () => {
  it("parses the exact version ID from Wrangler structured output", () => {
    const output = [
      JSON.stringify({ type: "wrangler-session", version: 1 }),
      JSON.stringify({
        type: "version-upload",
        worker_name: "aquilla-identity",
        version_id: "version-123",
      }),
    ].join("\n")
    expect(parseWranglerOutput(output, "version-upload")).toMatchObject({
      worker_name: "aquilla-identity",
      version_id: "version-123",
    })
  })

  it("tags versions with the actual Worker namespace and environment", () => {
    expect(
      deploymentVersionTag("aquilla-identity", "development", "abcdef1234567890"),
    ).toBe("aquilla-identity-development-abcdef123456")
  })

  it("accepts only the immutable preview URL for the uploaded Worker version", () => {
    expect(versionPreviewOrigin({
      worker_name: "aquilla-web",
      version_id: WEB_VERSION_ID,
      preview_url: WEB_PREVIEW_ORIGIN,
    }, "aquilla-web")).toBe(WEB_PREVIEW_ORIGIN)

    expect(() => versionPreviewOrigin({
      worker_name: "aquilla-web",
      version_id: WEB_VERSION_ID,
      preview_url: "https://different-aquilla-web.blue-darkness-7674.workers.dev",
    }, "aquilla-web")).toThrow("expected https://a66aa4e6-aquilla-web")
  })

  it("verifies immutable web assets before promoting traffic", async () => {
    const order: string[] = []
    await runVerifiedDeployment({
      surface: "web",
      environment: "production",
      sourceId: "abcdef123456",
      upload: vi.fn(async () => {
        order.push("upload")
        return { versionId: WEB_VERSION_ID, previewOrigin: WEB_PREVIEW_ORIGIN }
      }),
      verifyVersion: vi.fn(async () => {
        order.push("verify-bindings")
        return WEB_VERSION_ID
      }),
      verifyWebPreview: vi.fn(async () => {
        order.push("verify-immutable-assets")
      }),
      promoteVersion: vi.fn(async () => {
        order.push("promote")
      }),
      verifyDeployment: vi.fn(async () => {
        order.push("verify-traffic")
        return WEB_VERSION_ID
      }),
      verifyArtifacts: vi.fn(),
    })

    expect(order).toEqual([
      "upload",
      "verify-bindings",
      "verify-immutable-assets",
      "promote",
      "verify-traffic",
    ])
  })

  it("leaves production traffic untouched when immutable web assets are incomplete", async () => {
    const promoteVersion = vi.fn()
    const verifyDeployment = vi.fn()

    await expect(runVerifiedDeployment({
      surface: "web",
      environment: "production",
      sourceId: "abcdef123456",
      upload: vi.fn().mockResolvedValue({
        versionId: WEB_VERSION_ID,
        previewOrigin: WEB_PREVIEW_ORIGIN,
      }),
      verifyVersion: vi.fn().mockResolvedValue(WEB_VERSION_ID),
      verifyWebPreview: vi.fn().mockRejectedValue(
        new Error("SPA asset /assets/missing.js returned HTML instead of JavaScript"),
      ),
      promoteVersion,
      verifyDeployment,
      verifyArtifacts: vi.fn(),
    })).rejects.toThrow("returned HTML instead of JavaScript")

    expect(promoteVersion).not.toHaveBeenCalled()
    expect(verifyDeployment).not.toHaveBeenCalled()
  })

  it("verifies the exact production version before promotion and again after", async () => {
    const order: string[] = []
    const upload = vi.fn(async () => {
      order.push("upload")
      return "version-123"
    })
    const verifyVersion = vi.fn(async () => {
      order.push("verify-version")
      return "version-123"
    })
    const promoteVersion = vi.fn(async () => {
      order.push("promote")
    })
    const verifyDeployment = vi.fn(async () => {
      order.push("verify-deployment")
      return "version-123"
    })

    await runVerifiedDeployment({
      surface: "identity",
      environment: "production",
      expectedWorker: "aquilla-identity",
      sourceId: "abcdef123456",
      upload,
      verifyVersion,
      promoteVersion,
      verifyDeployment,
    })

    expect(order).toEqual([
      "upload",
      "verify-version",
      "promote",
      "verify-deployment",
    ])
  })

  it("rejects an unsafe SPA artifact before upload", async () => {
    const upload = vi.fn()
    const verifyArtifacts = vi.fn(() => {
      throw new Error("unsafe deployment artifact")
    })

    await expect(runVerifiedDeployment({
      surface: "web",
      environment: "production",
      upload,
      verifyArtifacts,
    })).rejects.toThrow("unsafe deployment artifact")

    expect(verifyArtifacts).toHaveBeenCalledWith(path.resolve(import.meta.dirname, "..", "dist"))
    expect(upload).not.toHaveBeenCalled()
  })

  it("uses the environment-configured Worker name while promoting the captured ID", async () => {
    const calls: string[][] = []
    const spawnCommand = ((_: string, args: readonly string[], options: {
      env?: NodeJS.ProcessEnv
    }) => {
      calls.push([...args])
      if (args.includes("upload")) {
        writeFileSync(
          options.env?.WRANGLER_OUTPUT_FILE_PATH as string,
          `${JSON.stringify({
            type: "version-upload",
            worker_name: "aquilla-identity",
            version_id: "version-123",
          })}\n`,
        )
      }
      const child = new EventEmitter()
      queueMicrotask(() => child.emit("exit", 0, null))
      return child
    }) as unknown as typeof spawn

    await runVerifiedDeployment({
      surface: "identity",
      environment: "production",
      expectedWorker: "aquilla-identity",
      sourceId: "abcdef123456",
      spawnCommand,
      verifyVersion: vi.fn().mockResolvedValue("version-123"),
      verifyDeployment: vi.fn().mockResolvedValue("version-123"),
    })

    expect(calls).toEqual([
      expect.arrayContaining([
        "versions",
        "upload",
        "--env=production",
      ]),
      expect.arrayContaining([
        "versions",
        "deploy",
        "version-123@100%",
        "--env=production",
      ]),
      expect.arrayContaining([
        "triggers",
        "deploy",
        "--env=production",
      ]),
    ])
    expect(calls.flat()).not.toContain("--name=aquilla-identity")
  })

  it("verifies development previews without promoting them", async () => {
    const verifyVersion = vi.fn().mockResolvedValue("preview-123")
    const promoteVersion = vi.fn()
    const verifyDeployment = vi.fn()

    await runVerifiedDeployment({
      surface: "identity",
      environment: "development",
      promote: false,
      expectedWorker: "aquilla-identity",
      sourceId: "abcdef123456",
      upload: vi.fn().mockResolvedValue("preview-123"),
      verifyVersion,
      promoteVersion,
      verifyDeployment,
    })

    expect(verifyVersion).toHaveBeenCalledWith(
      "identity",
      "development",
      "preview-123",
      { workerName: "aquilla-identity" },
    )
    expect(promoteVersion).not.toHaveBeenCalled()
    expect(verifyDeployment).not.toHaveBeenCalled()
  })

  it("refuses to promote environment bindings into another Worker namespace", async () => {
    await expect(
      runVerifiedDeployment({
        surface: "identity",
        environment: "development",
        expectedWorker: "aquilla-identity",
        sourceId: "abcdef123456",
      }),
    ).rejects.toThrow("refusing to promote development bindings to aquilla-identity")
  })
})

// The production deploys of 2026-12-11: the binding check found the uploaded
// version, and twenty seconds later `wrangler versions deploy` could not.
describe("promoting a version Cloudflare cannot find yet", () => {
  const VERSION_NOT_FOUND = [
    "✘ [ERROR] A request to the Cloudflare API (/accounts/account/workers/scripts/aquilla-identity/versions/version-123) failed.",
    "",
    "  The requested Worker version could not be found, please check the ID being passed and try again. [code: 100146]",
  ].join("\n")

  // Stands in for pnpm with a real child process, so the pipe the deployer
  // reads stderr through is a real one: `versions deploy` fails with each
  // queued stderr in turn and then succeeds; every other command succeeds.
  function wrangler(promoteFailures: string[]) {
    const calls: { args: string[]; stdio: unknown }[] = []
    const spawnCommand = ((_: string, args: readonly string[], options: {
      cwd?: string
      env?: NodeJS.ProcessEnv
      stdio?: "inherit" | ("inherit" | "pipe")[]
    }) => {
      calls.push({ args: [...args], stdio: options.stdio })
      if (args.includes("upload")) {
        writeFileSync(
          options.env?.WRANGLER_OUTPUT_FILE_PATH as string,
          `${JSON.stringify({
            type: "version-upload",
            worker_name: "aquilla-identity",
            version_id: "version-123",
          })}\n`,
        )
      }
      const failure = args.includes("versions") && args.includes("deploy")
        ? promoteFailures.shift()
        : undefined
      const script = failure === undefined
        ? ""
        : "process.stderr.write(process.argv[1]); process.exitCode = 1"
      return spawn(process.execPath, ["-e", script, ...(failure === undefined ? [] : [failure])], {
        cwd: options.cwd,
        stdio: options.stdio,
      })
    }) as unknown as typeof spawn
    const commands = () => calls.map(({ args }) => args.slice(2, 4).join(" "))
    return { calls, commands, spawnCommand }
  }

  function deploy(spawnCommand: typeof spawn, poll: (delay: number) => Promise<unknown>) {
    return runVerifiedDeployment({
      surface: "identity",
      environment: "production",
      expectedWorker: "aquilla-identity",
      sourceId: "abcdef123456",
      spawnCommand,
      poll,
      verifyVersion: vi.fn().mockResolvedValue("version-123"),
      verifyDeployment: vi.fn().mockResolvedValue("version-123"),
    })
  }

  // Three to five real `node -e` children each; the default 5 s is too close
  // on a loaded runner.
  const TIMEOUT_MS = 30_000

  it("promotes again, and keeps what wrangler said in the log", { timeout: TIMEOUT_MS }, async () => {
    const written = vi.spyOn(process.stderr, "write").mockReturnValue(true)
    const said = vi.spyOn(console, "log").mockImplementation(() => {})
    const poll = vi.fn().mockResolvedValue(undefined)
    const { calls, commands, spawnCommand } = wrangler([VERSION_NOT_FOUND, VERSION_NOT_FOUND])
    try {
      await expect(deploy(spawnCommand, poll)).resolves.toMatchObject({ versionId: "version-123", promoted: true })

      expect(commands()).toEqual([
        "versions upload",
        "versions deploy",
        "versions deploy",
        "versions deploy",
        "triggers deploy",
      ])
      expect(poll.mock.calls).toEqual([[10_000], [10_000]])
      expect(calls[1].stdio).toEqual(["inherit", "inherit", "pipe"])
      expect(written.mock.calls.map(([chunk]) => String(chunk)).join(""))
        .toBe(`${VERSION_NOT_FOUND}${VERSION_NOT_FOUND}`)
      expect(said).toHaveBeenCalledWith(expect.stringContaining(
        "Cloudflare cannot find version version-123 yet (attempt 1 of 19)",
      ))
    } finally {
      written.mockRestore()
      said.mockRestore()
    }
  })

  it("does not promote again after any other failure", { timeout: TIMEOUT_MS }, async () => {
    const written = vi.spyOn(process.stderr, "write").mockReturnValue(true)
    const poll = vi.fn()
    const { commands, spawnCommand } = wrangler(["✘ [ERROR] Authentication error [code: 10000]"])
    try {
      await expect(deploy(spawnCommand, poll)).rejects.toThrow("pnpm exited with status 1")

      expect(commands()).toEqual(["versions upload", "versions deploy"])
      expect(poll).not.toHaveBeenCalled()
    } finally {
      written.mockRestore()
    }
  })
})
