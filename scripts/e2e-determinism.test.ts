import { existsSync, readdirSync, readFileSync } from "node:fs"
import { builtinModules } from "node:module"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { describe, expect, it } from "vitest"
import {
  authStateFile,
  readPersistedSession,
  writePersistedSession,
} from "../e2e/helpers/auth-state"
import { resetBackend } from "../e2e/helpers/seed"
import {
  isRetryableTransportError,
  withTransportRetry,
} from "../e2e/helpers/transport-retry"

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

function sourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(root, entry.name)
    if (entry.isDirectory()) return sourceFiles(absolute)
    return /\.(?:ts|tsx)$/.test(entry.name) ? [absolute] : []
  })
}

describe("E2E determinism guardrails", () => {
  it("runs before every standard E2E entrypoint", () => {
    const packageJson = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ) as { scripts?: Record<string, string> }
    const scripts = packageJson.scripts ?? {}

    expect(scripts["test:e2e:guard"]).toBe(
      "vitest run scripts/e2e-determinism.test.ts scripts/e2e-impact.test.ts scripts/lib/e2e-lock.test.ts scripts/lib/worktree-install-guard.test.ts scripts/lib/spawn-command.test.ts scripts/lib/playwright-loader-env.test.ts scripts/lib/listening-pids.test.ts",
    )

    for (const scriptName of [
      "test:e2e:smoke",
      "test:e2e:affected",
      "test:e2e",
      "test:e2e:shard",
      "test:e2e:ui",
      "test:e2e:debug",
      "test:e2e:production:timing",
    ]) {
      expect(scripts[scriptName], `${scriptName} must run the policy guard`).toMatch(
        /^pnpm run test:e2e:guard && /,
      )
    }
  })

  it("keeps the production timing probe out of every local E2E run", () => {
    // AQU-1024: e2e/specs/production drives a DEPLOYED environment with real
    // credentials and commits a real event. Dropping this exclusion would make
    // `pnpm test:e2e` fire it against production from a developer's laptop.
    const source = readFileSync(
      path.join(REPO_ROOT, "e2e/config/playwright.config.web.ts"),
      "utf8",
    )
    expect(source).toMatch(/testIgnore:\s*\[\s*"\*\*\/production\/\*\*"/)
  })

  it("keeps UI waits tied to observable state", () => {
    const files = [
      ...sourceFiles(path.join(REPO_ROOT, "e2e/specs")),
      ...sourceFiles(path.join(REPO_ROOT, "e2e/helpers")),
    ]
    const violations: string[] = []

    for (const file of files) {
      const source = readFileSync(file, "utf8")
      const relative = path.relative(REPO_ROOT, file)
      if (/\.waitForTimeout\s*\(/.test(source)) {
        violations.push(`${relative}: fixed browser sleep`)
      }
      if (/waitForLoadState\s*\(\s*["']networkidle["']\s*\)/.test(source)) {
        violations.push(`${relative}: networkidle used as application readiness`)
      }
      if (file.endsWith(".smoke.spec.ts") && /\.catch\(\s*\(\)\s*=>\s*false\s*\)/.test(source)) {
        violations.push(`${relative}: swallowed conditional probe`)
      }
      if (
        file.endsWith(".smoke.spec.ts")
        && /expect\([\s\S]{0,200}?\.locator\(\s*["']\[data-cell-id\]["']\s*\)\.first\(\)\s*\)\.toBeVisible/.test(source)
      ) {
        violations.push(`${relative}: bypasses Workspace.waitForEditor readiness contract`)
      }
      // AQU-1312: a screenshot/trace/video written to an absolute path only
      // exists on the OS it was typed on. `/private/tmp` is macOS-only, so the
      // sink threw ENOENT on Linux and the spec died before its first
      // assertion — a red smoke gate that said nothing about the app. Artifacts
      // belong in Playwright's own output directory, which the web config
      // already fills on failure (`screenshot: "only-on-failure"`), so reach for
      // `testInfo.outputPath()` or drop the line rather than naming a directory.
      for (const match of source.matchAll(/\bpath:\s*(["'`])((?:\/|[A-Za-z]:\\)[^"'`]*)\1/g)) {
        violations.push(`${relative}: absolute artifact path ${match[2]}`)
      }
    }

    expect(violations).toEqual([])
  })
})

describe("workspace import readiness", () => {
  it("does not treat immediate visibility probes as timed waits", () => {
    const source = readFileSync(
      path.join(REPO_ROOT, "e2e/helpers/page-objects/Workspace.ts"),
      "utf8",
    )
    // Playwright ignores isVisible's timeout. A cold lazy-loaded import
    // dialog must use a web-first assertion, not an immediate snapshot.
    expect(source).not.toMatch(/\.isVisible\(\s*\{\s*timeout:/)
  })
})

describe("E2E auth-state isolation", () => {
  it("namespaces sidecars by identity-worker origin", () => {
    const root = path.join(os.tmpdir(), "aquilla-auth-state-paths")
    const first = authStateFile("alice", "http://127.0.0.1:8787", root)
    const second = authStateFile("alice", "http://127.0.0.1:8887", root)

    expect(first).not.toBe(second)
    expect(path.dirname(first)).not.toBe(path.dirname(second))
  })

  it("never exposes partial JSON during concurrent publication", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "aquilla-auth-state-"))
    const base = "http://127.0.0.1:8787"
    const sessions = Array.from({ length: 40 }, (_, index) => ({
      jwt: `token-${index}-${"x".repeat(16_384)}`,
      username: "alice",
      email: "alice@example.test",
      createdAt: new Date(index).toISOString(),
    }))

    try {
      await writePersistedSession(sessions[0], base, root)
      const readers = Array.from({ length: 10 }, async () => {
        for (let index = 0; index < 80; index++) {
          const session = await readPersistedSession("alice", base, root)
          expect(session.username).toBe("alice")
          expect(session.email).toBe("alice@example.test")
          expect(session.jwt).toMatch(/^token-\d+-x+$/)
        }
      })
      const writers = sessions.slice(1).map((session) =>
        writePersistedSession(session, base, root),
      )

      await Promise.all([...readers, ...writers])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe("E2E backend-reset transport retry", () => {
  it("treats ECONNREFUSED / fetch failed as retryable and HTTP errors as not", () => {
    expect(isRetryableTransportError(
      Object.assign(new TypeError("fetch failed"), {
        cause: new Error("connect ECONNREFUSED 127.0.0.1:8787"),
      }),
    )).toBe(true)
    expect(isRetryableTransportError(new Error("backend reset failed: HTTP 500 — boom"))).toBe(false)
  })

  it("retries a transient transport error then returns", async () => {
    let calls = 0
    const result = await withTransportRetry(async () => {
      calls += 1
      if (calls < 2) throw new TypeError("fetch failed")
      return "ok"
    })
    expect(result).toBe("ok")
    expect(calls).toBe(2)
  })

  it("retries POST /__test__/reset when identity flaps, then succeeds", async () => {
    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls < 2) {
        throw Object.assign(new TypeError("fetch failed"), {
          cause: new Error("connect ECONNREFUSED 127.0.0.1:8787"),
        })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof fetch
    try {
      await resetBackend()
      expect(calls).toBe(2)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it("aborts the e2e shard when identity or sync wrangler exits", () => {
    const source = readFileSync(path.join(REPO_ROOT, "scripts/e2e-up.ts"), "utf8")
    expect(source).toContain("function abortIfWorkerDies")
    expect(source).toMatch(/abortIfWorkerDies\(identity,\s*"identity"\)/)
    expect(source).toMatch(/abortIfWorkerDies\(sync,\s*"sync"\)/)
  })

  it("keeps e2e ports off the live pnpm dev block and frees them on shutdown", () => {
    const source = readFileSync(path.join(REPO_ROOT, "scripts/e2e-up.ts"), "utf8")
    expect(source).toContain("E2E_PORT_SHIFT")
    expect(source).toContain("MANAGED_PORTS")
    // Shard 0 used to bind Vite 5173, sync 8788, and OpenRouter 9456 — the
    // same ports as `pnpm dev`. The shift must stay in the formulas.
    expect(source).toMatch(/const VITE_PORT = 5173 \+ E2E_PORT_SHIFT \+ K \* 100/)
    expect(source).toMatch(/const IDENTITY_PORT = 8787 \+ E2E_PORT_SHIFT \+ K \* 100/)
    expect(source).toMatch(/const SYNC_WORKER_PORT = 8788 \+ E2E_PORT_SHIFT \+ K \* 100/)
    expect(source).toMatch(/const OPENROUTER_MOCK_PORT = 9456 \+ E2E_PORT_SHIFT \+ K \* 100/)
    expect(source).not.toMatch(/const VITE_PORT = 5173 \+ K \* 100/)
    expect(source).not.toMatch(/const IDENTITY_PORT = 8787 \+ K \* 100/)
    expect(source).not.toMatch(/const SYNC_WORKER_PORT = 8788 \+ K \* 100/)
    // Shutdown must reap the e2e block so a later run (or a live dev stack)
    // does not inherit leftover workerd/vite listeners.
    expect(source).toMatch(/for \(const port of MANAGED_PORTS\) \{\s*await freePort\(port\)/)
    expect(source.match(/for \(const port of MANAGED_PORTS\)/g)?.length).toBe(2)
  })

  it("pins the IPv4 loopback in every local Postgres URL a worker dials", () => {
    // AQU-2107: the e2e reset reaches Postgres over a unix socket (`docker
    // exec`, or E2E_PG_ADMIN_URL), but the workers dial the Hyperdrive
    // connection string over TCP from inside workerd — the suite's only
    // resolver-dependent hop. A `localhost` that resolves to `::1` ahead of
    // 127.0.0.1 (the macOS /etc/hosts default) against a runtime publishing
    // 5432 on IPv4 only can then add connect latency the database never sees,
    // which is the leading explanation for that ticket's worker statement
    // timeouts on sub-millisecond queries. Whatever the final diagnosis,
    // resolution order must not decide whether the gating suite can reach its
    // database, so the host stays a literal.
    const offenders: string[] = []
    for (const file of sourceFiles(path.join(REPO_ROOT, "scripts"))) {
      if (/\.test\.ts$/.test(file)) continue
      const source = readFileSync(file, "utf8")
      if (/postgresql:\/\/[^\s"'`]*@localhost:/.test(source)) {
        offenders.push(path.relative(REPO_ROOT, file))
      }
    }
    expect(offenders).toEqual([])

    // The two stack entrypoints whose string the workers actually dial.
    const e2eUp = readFileSync(path.join(REPO_ROOT, "scripts/e2e-up.ts"), "utf8")
    expect(e2eUp).toContain("postgresql://aquilla:aquilla@127.0.0.1:5432/")
    const devStack = readFileSync(path.join(REPO_ROOT, "scripts/dev-stack.ts"), "utf8")
    expect(devStack).toContain("postgresql://aquilla:aquilla@127.0.0.1:5432/")
  })

  it("isolates Wrangler registry heartbeat files per e2e stack", () => {
    const source = readFileSync(path.join(REPO_ROOT, "scripts/e2e-up.ts"), "utf8")
    expect(source).toContain("isolatedWranglerName")
    expect(source).toMatch(
      /name:\s*isolatedWranglerName\(\s*"aquilla-identity-local",\s*SUFFIX\s*\)/,
    )
    expect(source).toMatch(
      /name:\s*isolatedWranglerName\(\s*"aquilla-sync-worker-local",\s*SUFFIX\s*\)/,
    )

    const spawnSource = readFileSync(
      path.join(REPO_ROOT, "scripts/lib/spawn-worker.ts"),
      "utf8",
    )
    expect(spawnSource).toContain("WRANGLER_REGISTRY_PATH")
    expect(spawnSource).toContain("MINIFLARE_REGISTRY_PATH")
    expect(spawnSource).toContain("defaultWranglerRegistryDir")
  })

  it("keeps worker files imported by e2e free of worker-only packages (root-only tsc -b)", () => {
    // Release verify, Tauri builds, and SPA deploys run `pnpm install` only at
    // the repo root before `tsc -b`, so `auth-worker/node_modules` and
    // `sync-worker/node_modules` do not exist there. Anything `e2e/` pulls in
    // from a worker must therefore resolve exclusively against root packages.
    const rootPkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    const rootPackages = new Set([
      ...Object.keys(rootPkg.dependencies ?? {}),
      ...Object.keys(rootPkg.devDependencies ?? {}),
    ])
    const builtins = new Set([
      ...builtinModules,
      ...builtinModules.map((mod) => `node:${mod}`),
    ])
    const workerRoots = [
      path.join(REPO_ROOT, "auth-worker") + path.sep,
      path.join(REPO_ROOT, "sync-worker") + path.sep,
      path.join(REPO_ROOT, "agent-worker") + path.sep,
    ]
    const isWorkerFile = (file: string) => workerRoots.some((root) => file.startsWith(root))

    function resolveRelative(fromFile: string, specifier: string): string | null {
      const base = path.resolve(path.dirname(fromFile), specifier)
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (existsSync(candidate) && /\.(?:ts|tsx)$/.test(candidate)) return candidate
      }
      return null
    }

    function packageName(specifier: string): string {
      if (specifier.startsWith("@")) {
        const [scope, name] = specifier.split("/")
        return name ? `${scope}/${name}` : specifier
      }
      return specifier.split("/")[0]
    }

    // TypeScript's own scanner: a regex over import syntax trips on quotes in
    // comments and on side-effect imports, and skips the import without a word.
    const importSpecifiers = (source: string): string[] =>
      ts.preProcessFile(source).importedFiles.map((imported) => imported.fileName)
    const e2eFiles = sourceFiles(path.join(REPO_ROOT, "e2e")).filter(
      (file) => !file.startsWith(path.join(REPO_ROOT, "e2e/tauri") + path.sep),
    )

    const visitedWorkerFiles = new Set<string>()
    const queue: string[] = []
    for (const file of e2eFiles) {
      const source = readFileSync(file, "utf8")
      for (const spec of importSpecifiers(source)) {
        if (!spec.startsWith(".")) continue
        const target = resolveRelative(file, spec)
        if (target && isWorkerFile(target) && !visitedWorkerFiles.has(target)) {
          visitedWorkerFiles.add(target)
          queue.push(target)
        }
      }
    }

    const violations: string[] = []
    while (queue.length > 0) {
      const file = queue.shift()!
      const source = readFileSync(file, "utf8")
      for (const spec of importSpecifiers(source)) {
        if (spec.startsWith(".")) {
          const target = resolveRelative(file, spec)
          if (target && isWorkerFile(target) && !visitedWorkerFiles.has(target)) {
            visitedWorkerFiles.add(target)
            queue.push(target)
          }
          continue
        }
        if (spec.startsWith("@/") || builtins.has(spec)) continue
        const pkg = packageName(spec)
        if (!rootPackages.has(pkg)) {
          violations.push(`${path.relative(REPO_ROOT, file)}: imports "${spec}" (not in root package.json)`)
        }
      }
    }

    expect(visitedWorkerFiles.has(path.join(REPO_ROOT, "auth-worker/src/lib/token-expiry-reminders.ts"))).toBe(true)
    expect(visitedWorkerFiles.has(path.join(REPO_ROOT, "auth-worker/src/lib/billing/workspace-entitlements.ts"))).toBe(true)
    expect(violations).toEqual([])
  })
})
