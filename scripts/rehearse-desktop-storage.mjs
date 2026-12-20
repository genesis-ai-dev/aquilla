// Run with tsx in a separate process. Wrangler pins the matching workerd
// emulator. All credentials, objects, signing keys and build files are temporary.
import assert from "node:assert/strict"
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { bundleUrl, DESKTOP_BUNDLE_BUCKET, signManifest } from "./lib/desktop-bundle.ts"
import { publishRelease } from "./lib/desktop-bundle-publication.ts"
import { localStorageRehearsal } from "./lib/desktop-bundle-storage.ts"
import { retainDesktop } from "./lib/desktop-retention.ts"

const wrangler = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))
const { Miniflare, convertV4MiniflareOptions } = wrangler("miniflare")
const accessKeyId = randomBytes(16).toString("hex")
const secretAccessKey = randomBytes(32).toString("hex")
const s3Credentials = { accessKeyId, secretAccessKey }
const mf = new Miniflare(convertV4MiniflareOptions({
  host: "127.0.0.1", compatibilityDate: "2026-01-01",
  script: 'addEventListener("fetch", e => e.respondWith(new Response(null, { status: 404 })))',
  r2Buckets: { TEST: { id: "aquilla-test", s3Credentials }, STORE: { id: DESKTOP_BUNDLE_BUCKET, s3Credentials } },
}))
const directory = mkdtempSync(join(tmpdir(), "aquilla-local-r2-"))
try {
  const { store, probe } = localStorageRehearsal(Number((await mf.ready).port), accessKeyId, secretAccessKey)
  await probe()
  assert.equal((await (await mf.getR2Bucket("TEST")).list()).objects.length, 0)
  const bucket = await mf.getR2Bucket("STORE")
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  writeFileSync(join(directory, "index.html"), "shared")
  const versions = ["2026.01.01.01", "2026.01.01.02", "2026.01.01.03", "2026.01.01.04"]
  for (const version of versions) {
    const archive = Buffer.from(version)
    writeFileSync(join(directory, "app.js"), version)
    const candidate = signManifest({
      schema: 1, sha: "a".repeat(40), version, url: bundleUrl("production", version),
      sha256: createHash("sha256").update(archive).digest("hex"), size: archive.length,
      minShellVersion: "0.2.4", createdAt: "2026-01-01T00:00:00Z",
    }, privateKey)
    const publish = () => publishRelease({
      env: "production", candidate, key: privateKey, archive, directory, storage: store, incremental: true,
      verifyPublicArchive: async () => {
        const saved = await bucket.get("production/" + version + "/bundle.tar.gz")
        assert.deepEqual(Buffer.from(await saved.arrayBuffer()), archive)
      },
    })
    assert.equal((await publish()).promoted, true)
    assert.equal((await publish()).promoted, false)
  }
  let age = 0
  const list = async () => {
    const { objects, truncated } = await bucket.list()
    assert.equal(truncated, false)
    return new Map(objects.map(o => [o.key, { size: o.size, etag: o.httpEtag, modified: o.uploaded.getTime() - age }]))
  }
  const sweep = apply => retainDesktop(store, list, publicKey, apply)
  assert.equal((await sweep(true)).candidates, 0)
  age = 31 * 86400000
  assert.equal((await sweep(false)).candidates, 4)
  assert.equal((await sweep(true)).candidates, 4)
  assert.equal((await sweep(false)).candidates, 0)
  const remaining = await list()
  assert.equal([...remaining.keys()].filter(k => k.includes("/objects/")).length, 4)
  assert.equal(remaining.has("production/" + versions[0] + "/bundle.tar.gz"), false)
  console.log("Local R2 passed concurrent conditional writes, four signed publications, retries and aged cleanup with shared assets")
} finally {
  rmSync(directory, { recursive: true, force: true })
  await mf.dispose()
}
