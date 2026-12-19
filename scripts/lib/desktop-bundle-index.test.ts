// @vitest-environment node
import { createHash, generateKeyPairSync, verify } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import { expect, it } from "vitest"
import { signManifest } from "./desktop-bundle"
import { buildAssetIndex } from "./desktop-bundle-index"

it("binds a deduplicated compressed inventory to one signed release", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const release = signManifest({
    schema: 1, version: "2026.12.18.01", sha: "abc1234", sha256: "a".repeat(64),
    size: 123, minShellVersion: "0.2.4", createdAt: "2026-12-18T11:00:00Z",
    url: "https://example.test/bundle.tar.gz",
  }, privateKey)
  const dir = mkdtempSync(join(tmpdir(), "inventory-"))
  try {
    for (const name of ["index.html", "alias.html"]) writeFileSync(join(dir, name), "test")
    const objects = new Map<string, Buffer>()
    const emit = (hash: string, data: Buffer) => objects.set(hash, data)
    const { body, signature } = buildAssetIndex(dir, release, privateKey, emit)
    const input = Buffer.concat([Buffer.from("aquilla-assets-v1\n"), body])
    expect(verify(null, input, publicKey, signature)).toBe(true)
    expect(objects.size).toBe(1)
    const index = JSON.parse(body.toString())
    expect(index.release).toBe(release.signature)
    expect(index.files).toHaveLength(2)
    for (const file of index.files) {
      const compressed = objects.get(file.object)!
      expect(compressed.length).toBe(file.compressed)
      expect(createHash("sha256").update(compressed).digest("hex")).toBe(file.object)
      expect(createHash("sha256").update(gunzipSync(compressed)).digest("hex")).toBe(file.sha256)
    }
    expect(() => buildAssetIndex(dir, { ...release, size: 42 }, privateKey, emit)).toThrow("signature")
    writeFileSync(join(dir, ".repair-index-v1"), "reserved")
    expect(() => buildAssetIndex(dir, release, privateKey, emit)).toThrow("clean build")
    rmSync(join(dir, ".repair-index-v1"))
    writeFileSync(join(dir, "asset-manifest.json"), "{}")
    expect(() => buildAssetIndex(dir, release, privateKey, emit)).toThrow("clean build")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
