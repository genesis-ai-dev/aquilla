// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { compare, requireStableBuild } from "./frontend-bandwidth.mjs"

let root, before, after
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bandwidth-"))
  before = join(root, "before")
  after = join(root, "after")
  for (const dir of [before, after]) {
    mkdirSync(join(dir, "assets"), { recursive: true })
    const json = JSON.stringify({ sha: dir, branch: "dev", builtAt: "date", contentHash: "1".repeat(64) })
    writeFileSync(join(dir, "version.json"), json)
    writeFileSync(join(dir, "index.html"), `<meta name="aq-build-sha" content="${dir}"><meta name="aq-build-at" content="date"><meta name="aq-build-branch" content="dev"><meta name="aq-content-hash" content="${"1".repeat(64)}"><script src="/assets/main.js"></script>`)
    writeFileSync(join(dir, "assets/main.js"), 'import("./app-chunk-abcdefgh.js")')
    writeFileSync(join(dir, "assets/app-chunk-abcdefgh.js"), "original")
  }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it("allows only metadata changes and distinguishes renamed assets from new bytes", () => {
  const report = compare(before, after)
  expect(report.changedScriptGzipBytes).toBe(0)
  requireStableBuild(report)
  expect(() => requireStableBuild(compare(before, before))).toThrow()
  rmSync(join(after, "assets/app-chunk-abcdefgh.js"))
  writeFileSync(join(after, "assets/app-chunk-bbbbbbbb.js"), "original")
  writeFileSync(join(after, "assets/main.js"), 'import("./app-chunk-bbbbbbbb.js")')
  const changed = compare(before, after)
  expect(changed.removed).toEqual(["assets/app-chunk-abcdefgh.js"])
  expect(changed.reused).toBe(1)
  expect(changed.estimatedReferenceOnlyGzipBytes).toBeGreaterThan(0)
  expect(() => requireStableBuild(changed)).toThrow()
})

it("rejects a corrupted script or missing entry even if a digest was reused", () => {
  writeFileSync(join(after, "assets/main.js"), "bad bytes")
  expect(() => requireStableBuild(compare(before, after))).toThrow()
  rmSync(join(before, "assets/main.js"))
  expect(() => compare(before, after)).toThrow("Missing entry")
})
