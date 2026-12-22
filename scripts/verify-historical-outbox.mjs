// Replay the two released IndexedDB writers in disposable, persistent profiles.
// No customer data or live requests. The separate LiveStore and worker checks
// cover eventlog materialization and server-side idempotency.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chromium, webkit } from "@playwright/test"
import ts from "typescript"

const writers = {
  "0.2.0": "a46902ae530ca34f9fe361c87acaec57c104552e", // same writer through 0.2.3
  "0.2.5": "6738f93117ec68ffaa4bed24d69486878e991525", // same writer as 0.2.4
}
function modules(version) {
  const commit = writers[version]
  const dir = process.argv[2] && commit ? join(process.argv[2], version) : null
  const hash = createHash("sha256")
  const files = ["sync/outbox", "sync/outbox-recovery", "offline/is-tauri", "storage/storage-pressure"]
  if (version !== "0.2.0") files.push("sync/offline-routing")
  if (!commit) files.push("sync/outbox-types", "sync/offline-stall-rescue", "sync/queue-order")
  const scripts = new Map()
  for (const file of files) {
    const path = "src/lib/" + file + ".ts"
    const source = commit && !dir
      ? execFileSync("git", ["show", commit + ":" + path], { encoding: "utf8" })
      : readFileSync(join(dir || ".", path), "utf8")
    hash.update(source)
    scripts.set("/" + file, ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }))
  }
  if (commit) assert.equal(hash.digest("hex"), version === "0.2.0"
    ? "09f8b76c1eca6b6f56a83c49dd0a97bc66812065f4dc834b1ae79174d1d1269f"
    : "ee7265cbb686d3e7d574deefae6792364644a9c25f4d0f81df097bc3e26e693a")
  // Neither quota eviction nor a native leader belongs on the IDB-only route.
  scripts.set("/sync/cells-cache", 'export function purgeCellsCacheForQuota(){throw Error("unexpected eviction")}')
  scripts.set("/offline/leader-watchdog", `
    export function isLeaderStalled(){throw Error("unexpected native route")}
    export {isLeaderStalled as subscribeLeaderStalled, isLeaderStalled as watchLeaderPersisted}`)
  scripts.set("/uuid", 'export { default as v7 } from "/uuid/v7.js"')
  for (const name of ["v7", "rng", "stringify", "validate", "regex"]) {
    scripts.set("/uuid/" + name + ".js", readFileSync("node_modules/uuid/dist/" + name + ".js", "utf8"))
  }
  return scripts
}

async function run(engine, profile, origin, scripts, action, input) {
  const context = await engine.launchPersistentContext(profile)
  try {
    await context.route("**/*", route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === "/") return route.fulfill({
        contentType: "text/html",
        body: '<script type="importmap">{"imports":{"@/lib/":"/","uuid":"/uuid"}}</script>',
      })
      if (!scripts.has(url.pathname)) return route.abort()
      return route.fulfill({ contentType: "text/javascript", body: scripts.get(url.pathname) })
    })
    const page = await context.newPage()
    await page.clock.setFixedTime(new Date(action === seed ? "2025-01-01T00:00:00Z" : "2025-09-01T00:00:00Z"))
    await page.goto(origin)
    return await page.evaluate(action, input)
  } finally {
    await context.close()
  }
}

async function seed() {
  const api = await import("/sync/outbox")
  const { journalTargetCommit, journalBatch } = await import("/sync/outbox-recovery")
  const owner = "first@example.test"
  const event = {
    id: "edit", kind: "target.cell.commit", projectId: "proj1", fileId: "file1",
    cellId: "GEN 1:2", parentId: "srv-GEN 1:2", schemaVersion: 1, author: owner,
    clientTs: Date.parse("2025-01-01T00:00:00Z"), laneId: "lane-a",
    payload: { value: "九 — café", valueHtml: "<p>九 — café</p>" },
  }
  api.setActiveOutboxOwner(owner)
  await api.enqueueOutboxEvents(Array.from({ length: 2001 }, (_, i) => ({
    ...event, id: "000-" + i, fileId: "older-file", cellId: "row-" + i,
  })))
  await api.enqueueOutboxEvent(event)
  await api.enqueueOutboxEvent({ ...event, id: "held", parentId: event.id })
  await api.quarantineOutboxEvents(["held"], { status: 403, reason: "permission" })
  const second = "second@example.test"
  api.setActiveOutboxOwner(second)
  await api.enqueueOutboxEvent({ ...event, author: second, id: "other", projectId: "proj2" })
  const records = await api.peekOutboxBatch(3000, { ownerKey: owner })
  const other = await api.peekOutboxBatch(3000, { ownerKey: second })
  const pending = records.find(row => row.id === "edit")
  // Simulate exit after journaling but before IndexedDB committed. A second
  // stale journal entry for an already held row must never reset its refusal.
  const interrupted = { ...pending, id: "interrupted", event: { ...event, id: "interrupted", parentId: "held" } }
  journalTargetCommit(interrupted)
  journalTargetCommit({ ...pending, id: "held", event: { ...event, id: "held", parentId: "edit" } })
  const batch = journalBatch ? Array.from({ length: 200 }, (_, i) => ({
    ...pending, id: "batch-" + i,
    event: { ...event, id: "batch-" + i, parentId: i ? "batch-" + (i - 1) : "interrupted" },
  })) : []
  if (batch.length && !journalBatch(batch)) throw Error("batch not journaled")
  return { records: [...records, interrupted, ...batch], other, event, keys: localStorage.length }
}

async function read(retry) {
  const api = await import("/sync/outbox")
  api.setActiveOutboxOwner("first@example.test")
  if (retry) await api.enqueueOutboxEvent(retry)
  const records = await api.peekOutboxBatch(3000)
  const pending = (await api.peekPendingOutboxBatch(3000)).map(row => row.id).sort()
  const scoped = await api.readFileOutbox("proj1", "file1")
  api.setActiveOutboxOwner("second@example.test")
  const other = await api.peekOutboxBatch(3000)
  return { scoped, records, pending, other, now: Date.now(), total: await api.outboxRecordCountAllOwners(), keys: localStorage.length }
}

const current = modules("current")
const byId = (a, b) => a.id.localeCompare(b.id)
for (const version of Object.keys(writers)) {
  const historical = modules(version)
  for (const engine of [chromium, webkit]) {
    const profile = mkdtempSync(join(tmpdir(), "aquilla-outbox-"))
    const origin = "https://" + randomUUID() + ".offline.test"
    try {
      const before = await run(engine, profile, origin, historical, seed)
      assert.equal(before.keys, version === "0.2.0" ? 2 : 3)
      assert.equal(before.other.length, 1)
      assert.equal(before.records.find(row => row.id === "held").status, "failed")
      assert.deepEqual(before.records.find(row => row.id === "edit").event, before.event)
      for (const retry of [null, before.event, null]) {
        const after = await run(engine, profile, origin, current, read, retry)
        assert.equal(after.total, version === "0.2.0" ? 2005 : 2205)
        assert.ok(after.now - before.records[0].enqueuedAt >= 240 * 86400000)
        assert.deepEqual(after.scoped.sort(byId), before.records.filter(row => row.event.fileId === "file1").sort(byId))
        assert.deepEqual(after.records.sort(byId), before.records.sort(byId))
        assert.deepEqual(after.other, before.other)
        assert.deepEqual(after.pending, before.records.filter(row => row.id !== "held").map(row => row.id).sort())
        assert.equal(after.keys, 0)
      }
      console.log(engine.name(), version, "passed eight-month reopen with 2001 older rows, recovery, owner isolation, held edit and duplicate retry")
    } finally {
      rmSync(profile, { recursive: true, force: true })
    }
  }
}
