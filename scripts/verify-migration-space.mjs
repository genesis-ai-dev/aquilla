// Use the actual storage API on a random test origin. Only the quota result
// and the clock are overridden for the low-space part of the rehearsal.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { chromium, webkit } from "@playwright/test"
import ts from "typescript"

const modules = new Map()
for (const file of ["offline/migration-space", "offline/store-id", "storage/storage-pressure"]) {
  const source = readFileSync(new URL("../src/lib/" + file + ".ts", import.meta.url), "utf8")
  modules.set("/" + file, ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }))
}

for (const engine of [chromium, webkit]) {
  const profile = mkdtempSync(join(tmpdir(), "aquilla-migration-"))
  const browser = await engine.launchPersistentContext(profile)
  try {
    const origin = "https://" + randomUUID() + ".offline.test"
    const page = await browser.newPage()
    await page.route("**/*", route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === "/") return route.fulfill({ body: "offline", contentType: "text/html" })
      if (!modules.has(url.pathname)) return route.abort()
      return route.fulfill({ body: modules.get(url.pathname), contentType: "text/javascript" })
    })
    await page.goto(origin)
    const setup = await page.evaluate(async () => {
      const api = await import("/offline/migration-space")
      const root = await navigator.storage.getDirectory()
      const estimate = await navigator.storage.estimate()
      let claimed = false
      const done = await api.prepareMigration(async () => null, 7, async () => { claimed = true })
      if (!claimed) throw new Error("Fresh store skipped the generation claim")
      await done()
      const dir = await root.getDirectoryHandle("livestore-aquilla-offline@test", { create: true })
      const handle = await dir.getFileHandle("events", { create: true })
      const file = await handle.createWritable()
      await file.write("unsent!")
      await file.close()
      return estimate.quota > estimate.usage
    })
    assert.equal(setup, true)
    for (const generation of [6, 7]) {
      // Leave the first intent in place and simulate a crash after claiming 7.
      await page.reload()
      const result = await page.evaluate(async current => {
        const api = await import("/offline/migration-space")
        const root = await navigator.storage.getDirectory()
        let free = 128 * 1024 * 1024 - 10
        const original = window.setTimeout
        window.setTimeout = (fn, delay, ...args) => original(fn, delay === 30_000 ? 10 : delay, ...args)
        Object.defineProperty(navigator.storage, "estimate", {
          value: async () => ({ quota: 500_000_000, usage: 500_000_000 - free }),
        })
        const changes = []
        api.subscribeMigrationPressure(() => {
          changes.push(api.migrationPressure())
          free += 100
        })
        const intent = ".aquilla-offline.rebuild-7"
        let claims = 0
        const claim = async () => {
          if (free < 128 * 1024 * 1024 + 7) throw new Error("Claimed before storage was available")
          await root.getFileHandle(intent)
          // Quota can change between the estimate and the marker write.
          // Retry the claim without clearing the warning or losing the intent.
          if (++claims === 1) throw new DOMException("Storage full", "QuotaExceededError")
        }
        const finish = await Promise.race([
          api.prepareMigration(async () => current, 7, claim),
          new Promise((_, reject) => original(() => reject(new Error("capacity did not recover")), 5000)),
        ])
        await root.getFileHandle(intent)
        if (current === 7) {
          await finish()
          try {
            await root.getFileHandle(intent)
            throw new Error("intent was not cleared")
          } catch (error) {
            if (error.name !== "NotFoundError") throw error
          }
        }
        const dir = await root.getDirectoryHandle("livestore-aquilla-offline@test")
        const edits = await dir.getFileHandle("events")
        const text = await (await edits.getFile()).text()
        if (current === 7) await root.removeEntry(dir.name, { recursive: true })
        return { changes, claims, text }
      }, generation)
      assert.deepEqual(result, { changes: [17, null, 0], claims: 2, text: "unsent!" })
    }
    console.log(engine.name(), "passed actual quota, simulated shortage, claim retry, interrupted upgrade, resumed readiness and edit preservation")
  } finally {
    await browser.close()
    rmSync(profile, { recursive: true, force: true })
  }
}
