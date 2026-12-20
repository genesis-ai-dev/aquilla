import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { parse } from "yaml"

interface Step { name?: string; run?: string; uses?: string; if?: string; env?: Record<string, string> }
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => readFileSync(path.join(root, file), "utf8")

describe("native smoke build isolation (AQU-2640)", () => {
  it.each(["tauri-build.yml", "tauri-release.yml"])("%s preserves local smoke config and hosted installers", name => {
    const workflow = parse(read(`.github/workflows/${name}`))
    expect(workflow.jobs.build.strategy.matrix.include).toContainEqual({
      os: "macos-15-intel", target: "x86_64-apple-darwin",
    })
    const steps = Object.values(workflow.jobs).flatMap(job => (job as { steps?: Step[] }).steps ?? [])
    const hosted = steps.findIndex(step => step.run === "pnpm run build:hosted")
    const rehearsal = steps.findIndex(step => step.run === "pnpm exec tsx scripts/rehearse-desktop-index.ts dist")
    const packageStep = steps.findIndex(step =>
      step.name === "Build unsigned installers" || step.name === "Build e2e binary")
    expect(hosted).toBeGreaterThanOrEqual(0)
    expect(rehearsal).toBeGreaterThan(hosted)
    expect(packageStep).toBeGreaterThan(rehearsal)
    expect(steps[rehearsal].env).toBeUndefined()
    expect(steps[rehearsal].if).toContain("src-tauri/src/hot_bundle/incremental.rs")
    const build = steps.find(step => step.name === "Build e2e binary")!
    expect(build.if ?? "").not.toContain("x86_64-apple-darwin")
    // Tauri merges configuration left-to-right. The former final unsigned
    // override erased the local build command and embedded production assets.
    const configs = [...build.run!.matchAll(/--config\s+(\S+)/g)].map(match => JSON.parse(read(match[1])))
    const effective = Object.assign({}, ...configs.map(config => config.build))
    expect(effective.beforeBuildCommand).toBe("node scripts/build-desktop-e2e.mjs")
    expect(build.env?.NODE_OPTIONS).toContain("--max-old-space-size=")
    expect(build.env?.AQUILLA_BUNDLE_PUBKEY).toBeUndefined()
    if (name === "tauri-release.yml") {
      for (const feature of ["INCREMENTAL", "INSTALLER_REUSE", "METERED_DOWNLOAD",
        "WEB_REFRESH", "NAVIGATION_REFRESH", "BACKGROUND_REFRESH"]) {
        const flag = "AQUILLA_ENABLE_" + feature
        expect(workflow.jobs.build.env[flag]).toBe("${{ vars." + flag + " || '0' }}")
        for (const step of steps) expect(step.env?.[flag]).toBeUndefined()
      }
      expect(workflow.jobs.build.needs).toBe("offline-storage")
      const storage = workflow.jobs["offline-storage"]
      expect(storage.permissions).toEqual({ contents: "read" })
      expect(storage.environment).toBeUndefined()
      expect(storage.uses).toBe("./.github/workflows/desktop-storage-verify.yml")
      const check = parse(read(storage.uses))
      expect(check.on.pull_request.paths).toContain("src/lib/offline/**")
      expect(check.on).toHaveProperty("workflow_call")
      const job = check.jobs["offline-storage"]
      expect(job.permissions).toEqual({ contents: "read" })
      expect(job.environment).toBeUndefined()
      expect(job.steps.map((step: Step) => step.run)).toEqual(expect.arrayContaining([
        "pnpm exec tsx scripts/rehearse-desktop-storage.mjs",
        "node scripts/verify-migration-space.mjs",
        "node scripts/verify-offline-generation.mjs",
        "node scripts/verify-historical-outbox.mjs historical-writers",
        "node scripts/verify-historical-store.mjs historical-writers --require-storage",
      ]))
      const smoke = steps.findIndex(step => step.name === "Run Tauri e2e smoke suite")
      const restore = steps.findIndex(step => step.name === "Restore hosted frontend after native smoke")
      const publish = steps.findIndex(step => step.uses?.startsWith("tauri-apps/tauri-action@"))
      const signer = steps.findIndex(step => step.run === "./scripts/windows-release-signing.ps1")
      expect(signer).toBeGreaterThan(restore)
      expect(signer).toBeLessThan(publish)
      expect(steps[signer].if).toBe("runner.os == 'Windows'")
      const verify = parse(read(".github/workflows/desktop-release-verify.yml")).jobs.verify
      expect(verify.strategy.matrix.os).toContain("macos-15-intel")
      const gate = verify.steps.find((step: Step) => step.name === "Verify").run
      expect(gate).toContain('desktop-release-verify.ts "$baseline" --launch')
      expect(gate).toContain("AQUILLA_REQUIRE_AUTHENTICODE=1")
      expect(gate).toContain("desktop-release-verify.ts v0.2.4 --launch")
      expect(gate).toContain("desktop-release-verify.ts v0.2.5 --launch")
      expect(restore).toBeGreaterThan(smoke)
      expect(publish).toBeGreaterThan(restore)
      expect(steps[restore].if).toBe(build.if)
      expect(steps[restore].run).toBe("pnpm run build:hosted")
      expect(steps[restore].env?.VITE_AUTH_BASE).toBe("https://api.aquilla.app/identity")
      expect(steps[restore].env?.VITE_SYNC_WORKER_HOST).toBe("api.aquilla.app/sync")
      expect(steps[restore].env?.VITE_CHAT_BASE).toBe("https://api.aquilla.app/chat")
    }
  })
})
