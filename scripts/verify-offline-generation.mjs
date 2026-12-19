// Run with node scripts/verify-offline-generation.mjs on a host with both Playwright engines.
// Only the generation constant is stubbed. No production URL, credentials or profile.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, webkit } from "@playwright/test"
import ts from "typescript"

const source = readFileSync(new URL("../src/lib/offline/generation-guard.ts", import.meta.url), "utf8")
const modules = new Map(["leader-lock", "store-id"].map(name => {
  const text = readFileSync(new URL("../src/lib/offline/" + name + ".ts", import.meta.url), "utf8")
  return ["/" + name, ts.transpile(text, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext })]
}))
const guard = ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext })
// WebKit on macOS can retain OPFS across different temporary profile roots.
// Keep the origin stable across the reopen and unique across separate runs.
const origin = `https://${randomUUID()}.offline.test`
const claim = (page, generation) => page.evaluate(async value => {
  const api = await import("/guard.js")
  await api.claimOfflineGeneration(undefined, value)
  return api.opfsGenerationMarker.read()
}, generation)

for (const engine of [chromium, webkit]) {
  const profile = mkdtempSync(join(tmpdir(), "aquilla-marker-"))
  try {
    for (const reopen of [false, true]) {
      const context = await engine.launchPersistentContext(profile)
      try {
        await context.route("**/*", route => {
          switch (route.request().url()) {
            case origin + "/": return route.fulfill({ body: "offline test", contentType: "text/html" })
            case origin + "/guard.js": return route.fulfill({ body: guard, contentType: "text/javascript" })
            case origin + "/schema": return route.fulfill({
              body: "export const OFFLINE_DATA_GENERATION = 7", contentType: "text/javascript",
            })
            default: {
              const url = new URL(route.request().url())
              if (url.origin !== origin || !modules.has(url.pathname)) return route.abort()
              return route.fulfill({ body: modules.get(url.pathname), contentType: "text/javascript" })
            }
          }
        })
        const [a, b] = await Promise.all([context.newPage(), context.newPage()])
        await Promise.all([a.goto(origin), b.goto(origin)])
        if (!reopen) {
          assert.equal(await a.evaluate(async () => {
            const api = await import("/guard.js")
            return api.opfsGenerationMarker.read()
          }), null)
          assert.equal(await claim(a, 4), 4)
          // The prior document is still writing. A generation change must
          // wait for its leader without stealing the lock or opening a store.
          await a.evaluate(async () => {
            const { leaderLockName } = await import("/leader-lock")
            const { STORE_ID } = await import("/store-id")
            await new Promise((ready, reject) => {
              void navigator.locks.request(leaderLockName(STORE_ID), () =>
                new Promise(release => {
                  window.releaseFixtureLeader = release
                  ready()
                })
              ).catch(reject)
            })
          })
          assert.equal(await claim(b, 4), 4)
          await assert.rejects(claim(b, 5), /leader still active/)
          assert.equal(await claim(a, 4), 4)
          // Release while the new claim is in its retry window. The caller
          // does not issue a second request after the writer exits.
          const pending = claim(b, 5)
          await a.evaluate(async () => {
            await new Promise(resolve => setTimeout(resolve, 150))
            window.releaseFixtureLeader()
          })
          assert.equal(await pending, 5)
          const [older, newer] = await Promise.allSettled([claim(a, 6), claim(b, 7)])
          if (older.status === "rejected") assert.match(older.reason.message, /newer/)
          assert.deepEqual(newer, { status: "fulfilled", value: 7 })
          continue
        }
        assert.equal(await claim(a, 7), 7)
        await assert.rejects(claim(b, 6), /newer/)
        const retained = await a.evaluate(async () => {
          const api = await import("/guard.js")
          const root = await navigator.storage.getDirectory()
          const file = await root.getFileHandle(api.GENERATION_MARKER_FILE)
          const writer = await file.createWritable()
          await writer.write("7e0")
          await writer.close()
          try {
            await api.claimOfflineGeneration(undefined, 8)
          } catch {
            return (await file.getFile()).text()
          }
          throw new Error("Accepted a malformed marker")
        })
        assert.equal(retained, "7e0")
        // Remove only this run's deliberately corrupt fixture after proving
        // the application preserved it.
        await a.evaluate(async () => {
          const api = await import("/guard.js")
          const root = await navigator.storage.getDirectory()
          await root.removeEntry(api.GENERATION_MARKER_FILE)
        })
      } finally {
        await context.close()
      }
    }
    console.log(engine.name(), "passed fresh, live leader exclusion, concurrent, reopen, downgrade and corruption checks")
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
}
