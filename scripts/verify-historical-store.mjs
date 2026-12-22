// Real LiveStore leader, SQLite and OPFS. The old and current stores run in
// separate browser processes on the same origin, using the current lockfile.
// Run with the pinned sparse checkouts from tauri-release.yml as the argument.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { once } from "node:events"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { chromium, webkit } from "@playwright/test"
import { build } from "vite"

const writers = [
  ["0.2.0", 6, "85388c1a69fec77493c83d8e735d132395e62d6eae7a972fe7c6b3219475eec2"],
  ["0.2.5", 7, "441dc0baef206ae97eae14fff54cf2634b78a36ab280a7d414eafa115ffb9741"],
]
const audioSources = ["audio/bytes-cache.ts", "fs/opfs-fs.ts", "storage/opfs-availability.ts"]
const base = resolve(process.argv[2] ?? "historical-writers")
for (const [version, , digest] of writers) {
  const dir = join(base, version, "src/lib/offline")
  const hash = createHash("sha256")
  for (const file of readdirSync(dir).sort()) {
    if (file.endsWith(".ts") && !file.endsWith(".test.ts")) {
      hash.update(file).update(readFileSync(join(dir, file)))
    }
  }
  for (const file of audioSources) hash.update(file).update(readFileSync(join(dir, "..", file)))
  assert.equal(hash.digest("hex"), digest, "Unexpected offline writer " + version)
}

const audioId = "audio-GEN_1_1-1700000000000-testtake"
const entry = `
import { getOfflineStore } from "@/lib/offline/store"
import { schema, tables, OFFLINE_DATA_GENERATION } from "@/lib/offline/schema"
import { audioCacheGet, audioCachePut } from "@/lib/audio/bytes-cache"
import { Schema } from "@livestore/livestore"

window.__TAURI__ = {}
window.run = async (events, edit) => {
  if (events.length) {
    const existing = await Array.fromAsync((await navigator.storage.getDirectory()).keys())
    if (existing.length) throw Error("unexpected preexisting files " + existing.join(","))
  }
  const store = await getOfflineStore()
  for (const { name, args } of events) {
    const def = schema.eventsDefsMap.get(name)
    store.commit({ name, args: Schema.decodeUnknownSync(def.schema)(args) })
  }
  if (edit) {
    const def = schema.eventsDefsMap.get("v1.EventQueued")
    store.commit({ name: "v1.EventQueued", args: Schema.decodeUnknownSync(def.schema)(edit) })
    // Stop at the first local sync acknowledgement, before reading the
    // attachment, shutting down LiveStore or running any page cleanup.
    while (!store.syncStatus().isSynced) await new Promise(resolve => setTimeout(resolve, 30))
    return { acknowledged: edit.id, generation: OFFLINE_DATA_GENERATION }
  }
  // A durable attachment reference and its distinct OPFS cache entry.
  // Only the released writer gets seed events or permission to populate it.
  const audioId = ${JSON.stringify(audioId)}
  const clip = Uint8Array.from({ length: 128 * 1024 + 1 }, (_, i) => (i * 31 + (i >> 8)) & 255)
  if (events.length) await audioCachePut(audioId, "webm", clip)
  const rows = [...store.query(tables.eventQueue.select())].sort((a, b) => a.id.localeCompare(b.id))
  const queue = rows.map(({ id, status, cellId, payload }) => ({ id, status, cellId, payload }))
  const attachment = rows.find(row => row.kind === "cell.audio.attach")
  if (attachment?.payload.audioId !== audioId + ".webm" || attachment.payload.url !== "frontier-audio://" + attachment.payload.audioId) {
    throw Error("Attachment reference lost")
  }
  const [baseId, extension] = attachment.payload.audioId.split(".")
  const bytes = await audioCacheGet(baseId, extension)
  if (bytes?.length !== clip.length || !bytes.every((value, i) => value === clip[i])) {
    throw Error("Cached attachment bytes changed")
  }
  const records = Object.fromEntries(["projects", "files", "cells", "offlineProjects", "syncCursors"]
    .map(key => [key, [...store.query(tables[key].select())].sort((a, b) =>
      (a.id ?? a.projectId).localeCompare(b.id ?? b.projectId))]))
  const counts = Object.fromEntries(Object.entries(records).map(([key, rows]) => [key, rows.length]))
  while (!store.syncStatus().isSynced) await new Promise(resolve => setTimeout(resolve, 30))
  await store.shutdownPromise()
  const root = await navigator.storage.getDirectory()
  const handle = await root.getFileHandle("aquilla-offline.generation")
  const marker = await (await handle.getFile()).text()
  return { queue, counts, rows, records, marker, generation: OFFLINE_DATA_GENERATION }
}
`

// Only serve the generated entry, its workers and their SQLite engine.
const types = { js: "text/javascript", html: "text/html", wasm: "application/wasm" }
let dist
const serve = (request, response) => {
  const path = request.url === "/" ? "/index.html" : request.url
  if (path !== "/index.html" && !/^\/assets\/[\w.-]+\.(js|wasm)$/.test(path)) {
    return response.writeHead(404).end()
  }
  try {
    const bytes = readFileSync(join(dist, path))
    response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": types[path.split(".").at(-1)] })
    response.end(bytes)
  } catch { response.writeHead(404).end() }
}

async function open(engine, profile, version, events, server, edit) {
  dist = join(work, version, "dist")
  const context = await engine.launchPersistentContext(profile)
  try {
    const page = await context.newPage()
    page.on("pageerror", error => console.error(error.message))
    await page.goto("http://127.0.0.1:" + server.address().port)
    await page.waitForFunction(() => typeof window.run === "function")
    const result = await page.evaluate(input => Promise.race([
      window.run(input.events, input.edit).catch(error => {
        if (error.name !== "NewerOfflineDataError") throw error
        return { blockedBy: error.storedGeneration, build: error.buildGeneration }
      }),
      new Promise((_, reject) => setTimeout(() => reject(Error("Offline store timed out")), 60_000)),
    ]), { events, edit })
    if (edit) {
      assert.equal(result.acknowledged, edit.id)
      if (engine === chromium) {
        // Crash only this disposable profile's renderer. A rejected command
        // alone does not prove the renderer crashed.
        const session = await context.newCDPSession(page)
        const crashed = page.waitForEvent("crash", { timeout: 15_000 })
        void session.send("Page.crash").catch(() => {})
        await crashed
      }
      console.log(engine.name(), engine === chromium ? "renderer crashed" : "closing context",
        "after local acknowledgement without store shutdown")
    }
    return result
  } finally { await context.close() }
}

// Older checkouts can run the persistence test before storage preflight
// lands. The release workflow can require this additional drill explicitly.
const checkSpace = process.argv.includes("--require-storage") || existsSync("src/lib/offline/migration-space.ts")

// Only touch synthetic files in the disposable historical profile. Suspend
// the quota retry timer so directory replacement is deterministic.
async function interruptUpgrade(engine, profile, server) {
  dist = join(work, "current", "dist")
  const context = await engine.launchPersistentContext(profile)
  try {
    const page = await context.newPage()
    await page.goto("http://127.0.0.1:" + server.address().port)
    await page.waitForFunction(() => typeof window.run === "function")
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const stale = "livestore-aquilla-offline@probe-stale"
      const fresh = "livestore-aquilla-offline@probe-new"
      await root.getDirectoryHandle(stale, { create: true })
      const estimate = navigator.storage.estimate.bind(navigator.storage)
      navigator.storage.estimate = async () => ({ quota: 1, usage: 1 })
      const schedule = window.setTimeout.bind(window)
      window.setTimeout = (callback, delay, ...args) => {
        if (delay !== 30000) return schedule(callback, delay, ...args)
        window.resume = () => { window.resume = null; callback(...args) }
        return 1234
      }
      window.replaceScratch = async () => {
        await root.removeEntry(stale)
        const dir = await root.getDirectoryHandle(fresh, { create: true })
        const file = await dir.getFileHandle("probe", { create: true })
        const stream = await file.createWritable()
        await stream.write(new Uint8Array(1024))
        await stream.close()
        window.resume()
      }
      window.restoreCapacity = async () => {
        await root.removeEntry(fresh, { recursive: true })
        navigator.storage.estimate = estimate
        window.setTimeout = schedule
        window.resume()
      }
      window.Worker = class {
        constructor() { throw Error("interrupted before leader startup") }
      }
      window.run([]).catch(error => { window.stopped = error.message })
    })
    await page.waitForFunction(() => !!window.resume)
    const before = await page.evaluate(() => window.pressure())
    assert.ok(before >= 128 * 1024 * 1024)
    await page.evaluate(() => window.replaceScratch())
    await page.waitForFunction(() => !!window.resume)
    assert.equal(await page.evaluate(() => window.pressure()), before + 1024)
    const marker = () => page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const file = await root.getFileHandle("aquilla-offline.generation")
      return (await file.getFile()).text()
    })
    assert.equal(await marker(), "6")
    await page.evaluate(() => window.restoreCapacity())
    await page.waitForFunction(() => !!window.stopped)
    assert.match(await page.evaluate(() => window.stopped), /interrupted before leader startup/)
    const claimed = await marker()
    assert.ok(Number(claimed) > 6)
    const size = await page.evaluate(async generation => {
      const root = await navigator.storage.getDirectory()
      const intent = await root.getFileHandle(".aquilla-offline.rebuild-" + generation)
      return (await intent.getFile()).size
    }, claimed)
    assert.equal(size, 0)
    console.log(engine.name(), "low space held generation 6, interrupted at", claimed)
  } finally { await context.close() }
}

async function verify(engine, version, generation, server) {
  const fixtures = "src/lib/offline/__fixtures__"
  const manifest = JSON.parse(readFileSync(join(fixtures, "generations.sha256.json"), "utf8"))
  const bytes = readFileSync(join(fixtures, "eventlog-gen" + generation + ".json"))
  assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.generations[generation])
  const fixture = JSON.parse(bytes.toString("utf8"))
  const profile = mkdtempSync(join(work, "profile-"))
  const sample = fixture.events.find(event => event.name === "v1.EventQueued").args
  const attachment = {
    ...sample, id: "take", kind: "cell.audio.attach", parentId: null,
    payload: { audioId: audioId + ".webm", url: "frontier-audio://" + audioId + ".webm", slot: "recording", mimeType: "audio/webm" },
  }
  const original = await open(engine, profile, version, [...fixture.events, { name: "v1.EventQueued", args: attachment }], server)
  assert.equal(original.generation, generation)
  assert.equal(original.marker, String(generation))
  assert.deepEqual(original.counts, fixture.expected.counts)
  assert.deepEqual(original.queue, [
    ...fixture.expected.queue,
    { id: attachment.id, status: "pending", cellId: attachment.cellId, payload: attachment.payload },
  ].sort((a, b) => a.id.localeCompare(b.id)))
  // The current writer must append to this exact store and preserve the
  // previous pending parent and its owner through a second cold launch.
  const parent = original.rows.find(row => row.kind === "target.cell.commit" && row.status === "pending")
  assert.ok(parent, "missing pending parent")
  // Model edits separated by long offline intervals, including a second
  // interruption after migration. The first queued parent must stay intact.
  const timestamp = new Date(new Date(parent.clientTs).getTime() + 245 * 86400000).toISOString()
  const edit = {
    id: "after-upgrade", parentId: parent.id, kind: parent.kind, author: parent.author,
    projectId: parent.projectId, fileId: parent.fileId, cellId: parent.cellId,
    schemaVersion: 1, createdAt: timestamp, clientTs: timestamp,
    payload: { value: "after upgrade", valueHtml: "<p>after upgrade</p>" },
  }
  const expected = [...original.rows, {
    ...edit, clientTs: new Date(timestamp), createdAt: new Date(timestamp), status: "pending",
  }].sort((a, b) => a.id.localeCompare(b.id))
  if (checkSpace && generation === 6) await interruptUpgrade(engine, profile, server)
  const written = await open(engine, profile, "current", [], server, edit)
  assert.ok(written.generation >= generation)
  if (written.generation > generation) {
    // Before a current reader can mask a lost generation marker, check
    // that the released reader refuses the interrupted profile.
    const blocked = await open(engine, profile, version, [], server)
    assert.deepEqual(blocked, { blockedBy: written.generation, build: generation })
    console.log(engine.name(), version, "refused interrupted generation", written.generation)
  }
  for (let pass = 1; pass <= 3; pass++) {
    if (pass === 2) {
      const at = new Date(Date.parse(timestamp) + 245 * 86400000)
      const child = { ...edit, id: "second-reopen", parentId: edit.id, createdAt: at.toISOString(),
        clientTs: at.toISOString(), payload: { value: "九 — café", valueHtml: "<p>九 — café</p>" } }
      const saved = await open(engine, profile, "current", [], server, child)
      assert.equal(saved.generation, written.generation)
      expected.push({ ...child, clientTs: at, createdAt: at, status: "pending" })
      expected.sort((a, b) => a.id.localeCompare(b.id))
    }
    // No seed events are available to the new reader.
    const next = await open(engine, profile, "current", [], server)
    assert.equal(next.generation, written.generation)
    assert.equal(next.marker, String(next.generation))
    assert.deepEqual(next.counts, original.counts)
    assert.deepEqual(next.rows, expected)
    assert.deepEqual(next.records, original.records)
    // Reopen with the original reader between current launches. A blocked
    // downgrade must leave the upgraded store intact for the second launch.
    if (pass === 1 && next.generation > generation) {
      const blocked = await open(engine, profile, version, [], server)
      assert.deepEqual(blocked, { blockedBy: next.generation, build: generation })
      console.log(engine.name(), version, "refused generation", next.generation)
    }
    console.log(engine.name(), version, "reopen", pass, "generation", next.marker, "matched", next.rows.length, "edits and cached audio")
  }
}

const work = mkdtempSync(resolve(".offline-upgrade-"))
try {
  for (const version of [...writers.map(([name]) => name), "current"]) {
    const root = mkdtempSync(join(work, "build-"))
    const src = version === "current" ? resolve("src") : join(root, "src")
    if (version !== "current") {
      for (const file of ["offline", ...audioSources]) {
        cpSync(join(base, version, "src/lib", file), join(src, "lib", file), { recursive: true })
      }
    }
    const probe = version === "current" && checkSpace
      ? 'import { migrationPressure } from "@/lib/offline/migration-space"; window.pressure = migrationPressure;'
      : ""
    writeFileSync(join(root, "entry.js"), probe + entry)
    writeFileSync(join(root, "index.html"), '<!doctype html><script type="module" src="/entry.js"></script>')
    await build({
      root, configFile: false, publicDir: false, envFile: false, logLevel: "error",
      worker: { format: "es" }, resolve: { alias: { "@": src } },
      build: { target: "esnext", minify: false, outDir: join(work, version, "dist") },
    })
  }
  for (const engine of [chromium, webkit]) {
    for (const [version, generation] of writers) {
      // WebKit can share OPFS for the same origin across profile directories.
      // Use one loopback origin per writer, shared only with its own reopens.
      const server = createServer(serve)
      try {
        server.listen(0, "127.0.0.1")
        await once(server, "listening")
        await verify(engine, version, generation, server)
      } finally { await new Promise(resolve => server.close(resolve)) }
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
