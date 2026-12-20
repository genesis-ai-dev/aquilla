import { createHash, createPublicKey, sign, type KeyObject } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { gzipSync } from "node:zlib"
import { verifyManifest, type BundleManifest } from "./desktop-bundle"

// Detached signature over the exact inventory bytes. The signed v1 manifest
// is the binding to the existing archive, channel, shell floor and release.
// This builder has no network or promotion authority.
export function buildAssetIndex(
  dir: string,
  manifest: BundleManifest,
  key: KeyObject,
  emit: (digest: string, gzip: Buffer) => void,
) {
  if (manifest.schema !== 1 || !verifyManifest(manifest, createPublicKey(key))) throw new Error("Invalid archive signature")
  const files = []
  const paths = new Set<string>()
  const seen = new Set<string>()
  let total = 0
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    const source = path.join(entry.parentPath, entry.name)
    const name = path.relative(dir, source).split(path.sep).join("/")
    if (!entry.isFile() || name.split("/")[0].toLowerCase() === ".repair-index-v1" || /^(?:(asset-manifest|bundle)\.json|\.(tree|archive)-sha256)$/i.test(name)) throw new Error("Expected clean build")
    if (name.length > 240 || paths.has(name.toLowerCase()) || paths.size >= 8191 ||
      name.split("/").some(part => !/^[a-z0-9._-]+$/i.test(part) || part.endsWith(".") ||
        /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(part))) throw new Error("Invalid asset path")
    paths.add(name.toLowerCase())
    const data = readFileSync(source)
    total += data.length
    if (total > 512 * 1024 * 1024 || data.length > 32 * 1024 * 1024) throw new Error("Oversized build")
    const sha256 = createHash("sha256").update(data).digest("hex")
    const compressed = gzipSync(data)
    const object = createHash("sha256").update(compressed).digest("hex")
    if (!seen.has(object)) emit(object, compressed)
    seen.add(object)
    files.push({ path: name, size: data.length, sha256, object, compressed: compressed.length })
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  if (!files.some(f => f.path === "index.html" && f.size > 0)) throw new Error("Missing entry")
  const body = Buffer.from(JSON.stringify({ schema: 1, release: manifest.signature, files }))
  if (body.length > 2 * 1024 * 1024) throw new Error("Oversized index")
  const signature = sign(null, Buffer.concat([Buffer.from("aquilla-assets-v1\n"), body]), key)
  return { body, signature }
}

// Publish under the same channel as latest.json. Never advertise the inventory
// before its objects and signature are available. Object paths do not depend on
// the installed version.
export async function publishIndex(
  dir: string, manifest: BundleManifest, key: KeyObject,
  put: (path: string, data: Buffer) => Promise<void>,
) {
  if (!/^20\d{2}\.\d{2}\.\d{2}\.\d{2}$/.test(manifest.version)) throw new Error("Invalid release")
  const objects = new Map<string, Buffer>()
  const { body, signature } = buildAssetIndex(dir, manifest, key, (id, data) => objects.set(id, data))
  // Bound storage requests and finish every check before advertising the index.
  const entries = Array.from(objects)
  for (let offset = 0; offset < entries.length; offset += 8) {
    await Promise.all(entries.slice(offset, offset + 8).map(([id, data]) => put("objects/" + id, data)))
  }
  await put(manifest.version + "/assets.sig", signature)
  await put(manifest.version + "/assets.json", body)
}
