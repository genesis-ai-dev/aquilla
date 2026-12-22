import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { bundleUrl, signManifest, type BundleManifest } from "./desktop-bundle"
import { publishRelease } from "./desktop-bundle-publication"
import { inventory, retainDesktop } from "./desktop-retention"
import { desktopStorage, probeStorage, type ReleaseStorage, type StoredObject } from "./desktop-bundle-storage"

const { privateKey: key } = generateKeyPairSync("ed25519")
const dirs: string[] = []
const latest = "production/latest.json"
const first = "2026.12.19.01"
const next = "2026.12.19.02"
const archive = Buffer.from("archive")
function candidate(version = first, seconds = 0, data = archive) {
  return signManifest({
    schema: 1, sha: "a".repeat(40), version, url: bundleUrl("production", version),
    sha256: createHash("sha256").update(data).digest("hex"), size: data.length,
    minShellVersion: "0.2.4", createdAt: `2026-12-19T00:00:0${seconds}Z`,
  }, key)
}

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "desktop-publication-"))
  dirs.push(directory)
  writeFileSync(join(directory, "index.html"), "test")
  writeFileSync(join(directory, "app.js"), "one")
  const objects = new Map<string, StoredObject>()
  const writes: string[] = []
  const storage: ReleaseStorage = {
    async read(name) { return objects.get(name) ?? null },
    async put(name, data, match) {
      if ((objects.get(name)?.etag ?? null) !== match) return false
      writes.push(name)
      objects.set(name, { data, etag: '"v' + writes.length + '"' })
      return true
    },
  }
  const input = {
    env: "production" as const, key, directory, archive, storage, incremental: true,
    candidate: candidate(), verifyPublicArchive: vi.fn(async (_: BundleManifest) => {}),
  }
  return { input, objects, writes }
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

it("resumes each interrupted write including lost replies without changing the release", async () => {
  const control = fixture()
  await publishRelease(control.input)
  expect(control.writes.at(-1)).toBe(latest)
  for (const failure of control.writes) {
    for (const lostReply of [false, true]) {
      const { input, objects, writes } = fixture()
      const put = input.storage.put
      input.storage.put = async (name, data, match) => {
        if (name !== failure) return put(name, data, match)
        if (lostReply) await put(name, data, match)
        throw new Error("interrupted")
      }
      await expect(publishRelease(input)).rejects.toThrow("interrupted")
      expect(objects.has(latest)).toBe(lostReply && failure === latest)
      input.storage.put = put
      const retry = candidate(first, 1)
      const release = await publishRelease({ ...input, candidate: retry })
      const expected = failure.endsWith("publication.json") && !lostReply ? retry : input.candidate
      expect(release.manifest).toEqual(expected)
      expect(JSON.parse(objects.get(latest)!.data.toString())).toEqual(expected)
      expect(JSON.parse(objects.get("production/" + first + "/assets.json")!.data.toString()).release).toBe(expected.signature)
      expect(new Set(writes).size).toBe(writes.length)
    }
  }
})

it("reuses unchanged objects across releases and rejects stale or different builds", async () => {
  const { input, objects, writes } = fixture()
  await publishRelease(input)
  const initial = writes.length
  await publishRelease({ ...input, candidate: candidate(first, 2) })
  const replacement = Buffer.from("changed")
  await expect(publishRelease({ ...input, candidate: candidate(first, 1, replacement), archive: replacement })).rejects.toThrow("different")
  expect(writes).toHaveLength(initial)
  writeFileSync(join(input.directory, "app.js"), "two")
  const result = await publishRelease({ ...input, archive: replacement, candidate: candidate(next, 0, replacement) })
  expect(result.reused).toBe(1)
  expect(writes.slice(initial).filter(name => name.includes("/objects/"))).toHaveLength(1)
  const current = objects.get(latest)
  await expect(publishRelease(input)).rejects.toThrow("newer")
  expect(objects.get(latest)).toBe(current)
})

it("only one timestamp wins concurrent publication and an older writer cannot move the feed backwards", async () => {
  const { input, objects } = fixture()
  const [a, b] = await Promise.all([publishRelease(input), publishRelease({ ...input, candidate: candidate(first, 3) })])
  expect(a.manifest).toEqual(b.manifest)
  expect(a.promoted).not.toBe(b.promoted)
  const race = fixture()
  const { storage } = race.input
  const put = storage.put
  storage.put = async (name, data, match) => {
    if (name === latest) {
      storage.put = put
      await publishRelease({ ...race.input, candidate: candidate(next) })
    }
    return put(name, data, match)
  }
  await expect(publishRelease(race.input)).rejects.toThrow("feed changed")
  expect(JSON.parse(race.objects.get(latest)!.data.toString()).version).toBe(next)
  expect(objects.get(latest)).toBeDefined()
})

it("holds the old feed on corruption, unreadable storage, failed distribution checks or a mode switch", async () => {
  const { input, objects, writes } = fixture()
  await publishRelease(input)
  const current = objects.get(latest)
  const other = { ...input, candidate: candidate(next) }
  input.verifyPublicArchive.mockRejectedValueOnce(new Error("unavailable"))
  await expect(publishRelease(other)).rejects.toThrow("unavailable")
  await expect(publishRelease({ ...other, incremental: false })).rejects.toThrow("mode")
  const asset = writes.find(name => name.includes("/objects/"))!
  objects.get(asset)!.data = Buffer.from("corrupt")
  await expect(publishRelease(other)).rejects.toThrow("mismatch")
  expect(objects.get(latest)).toBe(current)
  objects.get(latest)!.data = Buffer.from("{}")
  await expect(publishRelease(other)).rejects.toThrow("Invalid")
  expect(writes.filter(k => k === latest)).toHaveLength(1)
})

it("publishes a full legacy archive with no object inventory when disabled", async () => {
  const { input, objects, writes } = fixture()
  await publishRelease({ ...input, incremental: false })
  expect(writes).toEqual([`production/${first}/publication.json`, `production/${first}/bundle.tar.gz`, latest])
  expect(JSON.parse(objects.get(latest)!.data.toString())).toEqual(input.candidate)
})

it("sends conditional writes to the bucket and treats only a missing key as absent", async () => {
  const requests: Request[] = []
  const responses = [
    new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 }),
    new Response("missing bucket", { status: 404 }),
    new Response("abc", { headers: { etag: '"v1"' } }),
    new Response(null, { status: 200 }), new Response(null, { status: 412 }),
    new Response(null, { status: 403 }),
  ]
  vi.stubGlobal("fetch", async (request: Request) => {
    requests.push(request)
    return responses.shift()!
  })
  const store = desktopStorage("a".repeat(32), "test", "test")
  expect(await store.read(latest, 12)).toBeNull()
  await expect(store.read(latest, 12)).rejects.toThrow("404")
  const head = await store.read(latest, 12)
  expect(head?.data.toString()).toBe("abc")
  expect(await store.put("production/objects/abc", archive, null)).toBe(true)
  expect(await store.put(latest, archive, head!.etag)).toBe(false)
  await expect(store.put(latest, archive, head!.etag)).rejects.toThrow("403")
  expect(requests[3].headers.get("if-none-match")).toBe("*")
  expect(requests[4].headers.get("if-match")).toBe('"v1"')
  expect(requests[4].headers.get("cache-control")).toBe("no-store")
  expect(requests[4].redirect).toBe("error")
})

async function retentionFixture() {
  const { input, objects } = fixture()
  for (const version of [first, next, "2026.12.19.03", "2026.12.19.04"]) {
    writeFileSync(join(input.directory, "app.js"), version)
    await publishRelease({ ...input, candidate: candidate(version) })
  }
  const remove = vi.fn(async (name: string) => { objects.delete(name) })
  const store = { ...input.storage, remove }
  const list = async () => new Map([...objects].map(([name, obj]) => [
    name, { size: obj.data.length, modified: 1, etag: obj.etag },
  ]))
  const run = (apply = true, scan = list) => retainDesktop(store, scan, createPublicKey(key), apply)
  return { objects, remove, list, run }
}

it("starts the grace period after supersession and preserves reusable hashes, receipts and legacy archives", async () => {
  const { objects, run, list } = await retentionFixture()
  const legacy = "production/2020.12.01.01/bundle.tar.gz"
  objects.set(legacy, { data: archive, etag: "legacy" })
  const prefix = "production/" + first + "/"
  const [old, shared] = JSON.parse(objects.get(prefix + "assets.json")!.data.toString()).files
  expect((await run(false)).retirements).toBe(3)
  expect((await run()).batch).toEqual([])
  const now = Date.now()
  expect((await run(true, async () => {
    const snapshot = await list()
    snapshot.get("production/retired/" + first)!.modified = now
    return snapshot
  })).batch).toEqual([])
  const report = await run(false)
  expect(report.batch).toEqual([prefix + "assets.json", prefix + "assets.sig", prefix + "bundle.tar.gz",
    "production/objects/" + old.object])
  expect(objects.has(prefix + "bundle.tar.gz")).toBe(true)
  await run()
  expect(objects.has(prefix + "publication.json")).toBe(true)
  expect(objects.has("production/objects/" + shared.object)).toBe(true)
  expect(objects.has(legacy)).toBe(true)
  expect((await run()).batch).toEqual([])
})

it("stops before deleting on incomplete, changed, corrupt or in-flight releases", async () => {
  const { objects, remove, run, list } = await retentionFixture()
  await run()
  const scan = vi.fn(list).mockResolvedValueOnce(await list()).mockResolvedValueOnce(new Map())
  await expect(run(true, scan)).rejects.toThrow("changed")
  const pending = "production/2026.12.19.05/publication.json"
  objects.set(pending, objects.get(latest)!)
  await expect(run()).rejects.toThrow("in progress")
  objects.delete(pending)
  const sig = "production/" + next + "/assets.sig"
  objects.get(sig)!.data[0] ^= 1
  await expect(run()).rejects.toThrow("Invalid asset index")
  objects.delete(sig)
  expect(await run()).toMatchObject({ incomplete: [next], batch: [] })
  objects.delete("production/2026.12.19.04/assets.sig")
  await expect(run()).rejects.toThrow("Invalid asset index")
  expect(remove).not.toHaveBeenCalled()
})

it("refuses partial inventories and repeated cursors", async () => {
  const page = { Contents: [{ Key: latest, Size: 2, ETag: "x", LastModified: new Date().toISOString() }],
    KeyCount: 1, IsTruncated: true, NextContinuationToken: "more" }
  await expect(inventory(async () => ({ ...page, KeyCount: 2 }))).rejects.toThrow("Incomplete")
  await expect(inventory(async token => token ? { ...page,
    Contents: [{ ...page.Contents[0], Key: "production/other" }] } : page)).rejects.toThrow("cursor")
  expect((await inventory(async () => ({ ...page, IsTruncated: false, NextContinuationToken: undefined }))).size).toBe(1)
})

it.each([3, 4])("uses only a disposable bucket and refuses unmanaged deletions (winner %i)", async winner => {
  const requests: Request[] = []
  const missing = () => new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 })
  const responses = [missing(), new Response(), new Response('{"value":1}', { headers: { etag: '"a"' } }),
    new Response(null, { status: 412 }), new Response(), new Response(null, { status: 412 }),
    new Response('{"value":2}', { headers: { etag: '"b"' } }),
    Response.json({ value: winner }, { headers: { etag: '"c"' } }), new Response(null, { status: 204 }), missing()]
  vi.stubGlobal("fetch", async (request: Request) => {
    requests.push(request)
    // Signing runs asynchronously. Either contender can reach fetch first.
    if (request.method === "PUT" && request.headers.get("if-match") === '"b"') {
      const candidate = await request.json() as { value: number }
      return new Response(null, { status: candidate.value === winner ? 200 : 412 })
    }
    return responses.shift()!
  })
  const account = "a".repeat(32)
  await expect(desktopStorage(account, "id", "secret").remove(latest)).rejects.toThrow("unmanaged")
  await expect(probeStorage(account, "id", "secret", "production")).rejects.toThrow("disposable")
  expect(requests).toHaveLength(0)
  await probeStorage(account, "id", "secret", "aquilla-test")
  expect(requests[10].method).toBe("DELETE")
  expect(requests.slice(7, 9).map(r => r.headers.get("if-match"))).toEqual(['"b"', '"b"'])
  expect(new Set(requests.map(request => request.url)).size).toBe(1)
  expect(requests[0].url).toContain("/aquilla-test/probe/")
  expect(requests[5].headers.get("if-match")).toBe('"a"')
})

it("preserves a restored archive and stops a sweep if promotion races the last check", async () => {
  const { run, objects, remove, list } = await retentionFixture()
  await run()
  const restored = "production/" + first + "/bundle.tar.gz"
  const recent = await list()
  recent.get(restored)!.modified = Date.now()
  expect((await run(true, async () => recent)).batch).toEqual([])
  const pointer = objects.get(latest)!
  let calls = 0
  const changed = async () => {
    const snapshot = await list()
    if (++calls === 2) objects.set(latest, { ...pointer, etag: "other" })
    return snapshot
  }
  await expect(run(true, changed)).rejects.toThrow("changed")
  expect(remove).not.toHaveBeenCalled()
})

it("fails a probe if storage accepts both publishers and still removes only the test key", async () => {
  let stored: string | null = null
  let attempts = 0
  const removed: string[] = []
  vi.stubGlobal("fetch", async (request: Request) => {
    if (request.method === "GET") return stored === null
      ? new Response("<Code>NoSuchKey</Code>", { status: 404 })
      : new Response(stored, { headers: { etag: '"' + attempts + '"' } })
    if (request.method === "DELETE") {
      removed.push(request.url)
      return new Response(null, { status: 204 })
    }
    attempts++
    if (attempts === 2 || attempts === 4) return new Response(null, { status: 412 })
    stored = await request.text()
    return new Response()
  })
  await expect(probeStorage("a".repeat(32), "id", "secret", "aquilla-test")).rejects.toThrow("exactly one")
  expect(attempts).toBe(6)
  expect(removed).toHaveLength(1)
  expect(removed[0]).toContain("/aquilla-test/probe/")
})

it.each([["assets.json"], ["assets.sig"], ["assets.json", "assets.sig", "bundle.tar.gz"]])(
  "ages superseded partial publications without guessing shared references (%s)", async (...missing) => {
    const { objects, remove, run, list } = await retentionFixture()
    const prefix = "production/" + first + "/"
    const marker = "production/retired/" + first
    for (const name of missing) objects.delete(prefix + name)
    expect(await run(false)).toMatchObject({ incomplete: [first], batch: [] })
    expect(objects.has(marker)).toBe(false)
    expect(await run()).toMatchObject({ incomplete: [first], batch: [] })
    expect(objects.has(marker)).toBe(true)
    expect((await run(true, async () => {
      const snapshot = await list()
      snapshot.get(marker)!.modified = Date.now()
      return snapshot
    })).batch).toEqual([])
    expect(remove).not.toHaveBeenCalled()
    const result = await run()
    expect(result.incomplete).toEqual([])
    expect(result.batch.some(name => name.startsWith("production/objects/"))).toBe(true)
    expect(objects.has(prefix + "publication.json")).toBe(true)
    expect((await run()).batch).toEqual([])
  },
)
