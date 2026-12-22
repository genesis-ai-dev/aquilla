import { verify, type KeyObject } from "node:crypto"
import { bundleUrl, verifyManifest, type BundleManifest } from "./desktop-bundle"
import type { ReleaseStorage } from "./desktop-bundle-storage"

type Inventory = Map<string, { size: number; modified: number; etag: string }>
const pointer = "production/latest.json"
const part = /^production\/(20\d\d\.\d\d\.\d\d\.\d\d)\/(publication\.json|bundle\.tar\.gz|assets\.json|assets\.sig)$/
const hash = /^[a-f0-9]{64}$/
const grace = 30 * 86400000

export async function inventory(page: (token?: string) => Promise<{
  Contents?: { Key: string; Size: number; LastModified: string; ETag: string }[]
  IsTruncated: boolean; KeyCount: number; NextContinuationToken?: string
}>) {
  const result: Inventory = new Map()
  const tokens = new Set<string>()
  let token: string | undefined
  do {
    const data = await page(token)
    if (!data.Contents?.length || data.KeyCount !== data.Contents.length || typeof data.IsTruncated !== "boolean") {
      throw new Error("Incomplete storage listing")
    }
    for (const entry of data.Contents) {
      const modified = Date.parse(entry.LastModified)
      if (!entry.Key.startsWith("production/") || result.has(entry.Key) || !Number.isFinite(modified) ||
          !entry.ETag || !Number.isSafeInteger(entry.Size) || entry.Size < 0) throw new Error("Invalid storage listing")
      result.set(entry.Key, { modified, etag: entry.ETag, size: entry.Size })
    }
    token = data.NextContinuationToken
    if (!!token !== data.IsTruncated || (token && tokens.has(token))) throw new Error("Invalid storage cursor")
    if (token) tokens.add(token)
  } while (token)
  return result
}

// Run only inside the same serialized job as the sole production publisher.
// A retirement marker starts the grace period when supersession is observed,
// even if a release was the latest one for years before that observation.
export async function retainDesktop(storage: ReleaseStorage & { remove(key: string): Promise<void> },
  list: () => Promise<Inventory>, publicKey: KeyObject, apply: boolean) {
  const head = await storage.read(pointer, 16384)
  if (!head) throw new Error("Missing production pointer")
  const latest: BundleManifest = JSON.parse(head.data.toString())
  if (!/^20\d\d\.\d\d\.\d\d\.\d\d$/.test(latest.version) || latest.url !== bundleUrl("production", latest.version) ||
      !verifyManifest(latest, publicKey)) throw new Error("Invalid production pointer")
  const items = await list()
  const current = "production/" + latest.version + "/"
  if (items.get(pointer)?.etag !== head.etag || !items.has(current + "publication.json") ||
      items.get(current + "bundle.tar.gz")?.size !== latest.size) throw new Error("Incomplete production release")
  const versions = new Set<string>()
  const keep = new Set<string>()
  const remove: string[] = [], mark: string[] = []
  const incomplete: string[] = []
  let protectedReleases = 0
  const cutoff = Date.now() - grace
  for (const name of items.keys()) {
    const match = part.exec(name)
    if (match) versions.add(match[1])
    else if (name.endsWith("/assets.json")) throw new Error("Unknown inventory owner")
  }
  const ordered = [...versions].sort().reverse()
  if (ordered[0] !== latest.version) throw new Error("Publication in progress")
  for (const [position, version] of ordered.entries()) {
    const prefix = "production/" + version + "/"
    const receipt = prefix + "publication.json"
    const index = prefix + "assets.json"
    const signature = prefix + "assets.sig"
    if (!items.has(receipt)) {
      if (items.has(index) || items.has(signature)) throw new Error("Unmanaged asset index")
      continue // Legacy full archives have no ownership receipt.
    }
    const marker = "production/retired/" + version
    if (position && !items.has(marker)) mark.push(marker)
    const retired = protectedReleases >= 3 && (items.get(marker)?.modified ?? Infinity) < cutoff
    const files = [index, signature, prefix + "bundle.tar.gz"].filter(name => items.has(name))
    if (retired && !files.length) continue
    const record = await storage.read(receipt, 16384)
    if (!record) throw new Error("Missing publication record")
    const { manifest, incremental } = JSON.parse(record.data.toString())
    if (manifest.version !== version || manifest.url !== bundleUrl("production", version) ||
        !verifyManifest(manifest, publicKey) || (!position && manifest.signature !== latest.signature)) {
      throw new Error("Invalid publication record")
    }
    if (retired) {
      // Respect a recent restore even if a stale marker still exists.
      if (files.every(name => items.get(name)!.modified < cutoff)) {
        remove.push(...files)
        continue
      }
    }
    // The receipt is reserved before uploading any bytes. A newer promotion
    // can supersede a writer that never finished. Record its grace period,
    // but freeze deletions until all retained references are known again.
    // Missing releases never displace one of the three protected versions.
    if (incremental === true && position > 0 && (!items.has(index) || !items.has(signature))) {
      incomplete.push(version)
      continue
    }
    if (items.get(prefix + "bundle.tar.gz")?.size === manifest.size) protectedReleases++
    if (incremental === false && !items.has(index) && !items.has(signature)) continue
    const [body, sig] = await Promise.all([storage.read(index, 2 * 1024 * 1024), storage.read(signature, 64)])
    if (incremental !== true || !body || !sig || !verify(null,
      Buffer.concat([Buffer.from("aquilla-assets-v1\n"), body.data]), publicKey, sig.data)) throw new Error("Invalid asset index")
    const parsed = JSON.parse(body.data.toString())
    if (parsed.schema !== 1 || parsed.release !== manifest.signature || !Array.isArray(parsed.files) ||
        !parsed.files.length) throw new Error("Wrong index identity")
    for (const file of parsed.files) {
      const name = "production/objects/" + file.object
      if (typeof file.object !== "string" || !hash.test(file.object) || !items.has(name) ||
          items.get(name)?.size !== file.compressed) throw new Error("Missing retained asset")
      keep.add(name)
    }
  }
  for (const [name, entry] of items) {
    if (/^production\/objects\/[a-f0-9]{64}$/.test(name) && entry.modified < cutoff && !keep.has(name)) remove.push(name)
  }
  // Bound each pass. Version-specific inventories always disappear before their objects.
  const batch = incomplete.length ? [] : remove.slice(0, 1000)
  if (apply && (mark.length || batch.length)) {
    const check = await list()
    if (items.size !== check.size || [...items].some(([k, v]) => check.get(k)?.etag !== v.etag ||
        check.get(k)?.modified !== v.modified || check.get(k)?.size !== v.size) || (await storage.read(pointer, 16384))?.etag !== head.etag) {
      throw new Error("Storage changed during retention")
    }
    for (const name of mark.slice(0, 100)) await storage.put(name, Buffer.from(latest.version), null)
    for (const [offset, name] of batch.entries()) {
      if (offset % 50 === 0 && (await storage.read(pointer, 16384))?.etag !== head.etag) {
        throw new Error("Feed changed during cleanup")
      }
      await storage.remove(name)
    }
  }
  return { apply, latest: latest.version, incomplete, retirements: mark.length, candidates: remove.length,
    batch, bytes: batch.reduce((sum, name) => sum + items.get(name)!.size, 0) }
}
