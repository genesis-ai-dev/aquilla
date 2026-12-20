import { createHash, createPublicKey, type KeyObject } from "node:crypto"
import { bundleObjectKey, bundleUrl, manifestObjectKey, verifyManifest, type BundleManifest, type DesktopBundleEnv } from "./desktop-bundle"
import { publishIndex } from "./desktop-bundle-index"
import type { ReleaseStorage } from "./desktop-bundle-storage"

const MAX_RECORD = 16 * 1024

interface Publication {
  env: DesktopBundleEnv
  candidate: BundleManifest
  key: KeyObject
  archive: Buffer
  incremental: boolean
  directory: string
  storage: ReleaseStorage
  verifyPublicArchive: (manifest: BundleManifest) => Promise<void>
}

function validate(manifest: BundleManifest, env: DesktopBundleEnv, key: KeyObject) {
  const date = manifest.version?.slice(0, 10).replaceAll(".", "-")
  if (manifest.schema !== 1 || !/^20\d{2}\.\d{2}\.\d{2}\.\d{2}$/.test(manifest.version) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date ||
      !/^\d+\.\d+\.\d+$/.test(manifest.minShellVersion) || !manifest.createdAt || /[\r\n]/.test(manifest.createdAt) ||
      manifest.url !== bundleUrl(env, manifest.version) || !/^[a-f0-9]{40}$/.test(manifest.sha) ||
      !/^[a-f0-9]{64}$/.test(manifest.sha256) || !Number.isSafeInteger(manifest.size) ||
      manifest.size < 1 || manifest.size > 512 * 1024 * 1024 ||
      !verifyManifest(manifest, createPublicKey(key))) throw new Error("Invalid desktop release or channel")
}

// Timestamps belong to the first successful reservation. Even a retry after
// losing the PUT response must reuse the original signature and exact bytes.
export async function publishRelease(input: Publication) {
  const { env, candidate, key, archive, storage } = input
  validate(candidate, env, key)
  if (archive.length !== candidate.size || createHash("sha256").update(archive).digest("hex") !== candidate.sha256) {
    throw new Error("Archive changed before publication")
  }
  const pointer = manifestObjectKey(env)
  const head = await storage.read(pointer, MAX_RECORD)
  const version = candidate.version
  const checkIdentity = (saved: BundleManifest) => {
    validate(saved, env, key)
    if (saved.version !== version || saved.sha !== candidate.sha || saved.sha256 !== candidate.sha256 ||
        saved.size !== candidate.size || saved.minShellVersion !== candidate.minShellVersion) {
      throw new Error("Release already reserved for different bytes or settings. Use a new version.")
    }
  }
  if (head) {
    const live: BundleManifest = JSON.parse(head.data.toString())
    validate(live, env, key)
    if (live.version > version) throw new Error("A newer desktop release is already live")
    if (live.version === version) {
      checkIdentity(live)
      await input.verifyPublicArchive(live)
      return { manifest: live, promoted: false, uploaded: 0, reused: 0 }
    }
  }

  // Reserve before any versioned upload. Create-only writes make even
  // concurrent publishers converge on a single identity and publication mode.
  const receipt = `${env}/${version}/publication.json`
  const planned = Buffer.from(JSON.stringify({ manifest: candidate, incremental: input.incremental }))
  if (!await storage.read(receipt, MAX_RECORD)) await storage.put(receipt, planned, null)
  const stored = await storage.read(receipt, MAX_RECORD)
  if (!stored) throw new Error("Missing desktop publication record")
  const { manifest, incremental }: { manifest: BundleManifest; incremental: boolean } = JSON.parse(stored.data.toString())
  checkIdentity(manifest)
  if (incremental !== input.incremental) throw new Error("Cannot change the publication mode of a reserved release")

  let uploaded = 0, reused = 0
  async function immutable(name: string, bytes: Buffer) {
    let object = await storage.read(name, bytes.length)
    if (!object) {
      if (await storage.put(name, bytes, null)) uploaded++
      else reused++
      object = await storage.read(name, bytes.length)
    } else reused++
    if (!object || !object.data.equals(bytes)) throw new Error(`Immutable object mismatch at ${name}`)
  }
  await immutable(bundleObjectKey(env, version), archive)
  await input.verifyPublicArchive(manifest)
  if (incremental) {
    await publishIndex(input.directory, manifest, key, (name, bytes) => immutable(`${env}/${name}`, bytes))
  }
  const body = Buffer.from(JSON.stringify(manifest, null, 2) + "\n")
  const promoted = await storage.put(pointer, body, head?.etag ?? null)
  const observed = await storage.read(pointer, MAX_RECORD)
  if (!observed?.data.equals(body)) throw new Error("Desktop feed changed during publication. Recheck the current release.")
  return { manifest, promoted, uploaded, reused }
}
