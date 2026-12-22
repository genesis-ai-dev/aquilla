import { createHash, randomUUID } from "node:crypto"
import { AwsClient } from "aws4fetch"
import { DESKTOP_BUNDLE_BUCKET } from "./desktop-bundle"

export interface StoredObject {
  data: Buffer
  etag: string
}

export interface ReleaseStorage {
  read(key: string, limit: number): Promise<StoredObject | null>
  // null creates a new key. Replacing a key always requires its observed ETag.
  put(key: string, data: Buffer, match: string | null): Promise<boolean>
}

export function desktopStorage(account: string, accessKeyId: string, secretAccessKey: string) {
  return connect(account, accessKeyId, secretAccessKey, DESKTOP_BUNDLE_BUCKET)
}

interface MaintenanceStorage extends ReleaseStorage {
  remove(key: string): Promise<void>
}

// Separate, loopback-only test entry point. No configurable endpoint for the publisher.
export function localStorageRehearsal(port: number, id: string, secret: string) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Expected local R2 port")
  const open = (name: string) => connect("0".repeat(32), id, secret, name, port)
  return { store: open(DESKTOP_BUNDLE_BUCKET), probe: () => checkConditions(open("aquilla-test")) }
}

function connect(account: string, accessKeyId: string, secretAccessKey: string, bucket: string, port?: number): MaintenanceStorage {
  if (!/^[a-f0-9]{32}$/.test(account) || !accessKeyId || !secretAccessKey) throw new Error("Missing desktop bucket credentials")
  const client = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto", retries: 0 })
  const base = port ? `http://127.0.0.1:${port}/cdn-cgi/local/r2/s3/${bucket}/` : `https://${account}.r2.cloudflarestorage.com/${bucket}/`
  const request = (key: string, init: RequestInit) => client.fetch(base + key, {
    ...init, redirect: "error", signal: AbortSignal.timeout(120_000),
  })
  return {
    async remove(key) {
      const allowed = bucket === DESKTOP_BUNDLE_BUCKET
        ? /^production\/(objects\/[a-f0-9]{64}|20\d{2}\.\d{2}\.\d{2}\.\d{2}\/(bundle\.tar\.gz|assets\.(json|sig)))$/
        : /^probe\/[a-f0-9-]{36}\/latest\.json$/
      if (!allowed.test(key)) throw new Error("Refusing unmanaged deletion")
      const response = await request(key, { method: "DELETE" })
      await response.body?.cancel()
      if (response.status !== 204) throw new Error(`Cannot remove ${key} (HTTP ${response.status})`)
    },
    async read(key, limit) {
      const response = await request(key, { method: "GET" })
      if (response.status === 404) {
        // An absent bucket or an HTTP error page is not an empty channel.
        const error = await response.text()
        if (error.includes("<Code>NoSuchKey</Code>")) return null
      }
      if (response.status !== 200 || !response.body) throw new Error(`Cannot read ${key} (HTTP ${response.status})`)
      const etag = response.headers.get("etag")
      if (!etag || etag === "*" || etag.startsWith("W/")) throw new Error(`Missing strong ETag for ${key}`)
      const chunks: Buffer[] = []
      let total = 0
      for await (const chunk of response.body) {
        total += chunk.length
        if (total > limit) throw new Error(`Oversized stored object ${key}`)
        chunks.push(Buffer.from(chunk))
      }
      return { data: Buffer.concat(chunks), etag }
    },
    async put(key, data, match) {
      const pointer = key.endsWith("/latest.json")
      if (!pointer && match !== null) throw new Error("Cannot replace an immutable release object")
      const response = await request(key, {
        method: "PUT",
        headers: {
          ...(match === null ? { "If-None-Match": "*" } : { "If-Match": match }),
          "X-Amz-Content-Sha256": createHash("sha256").update(data).digest("hex"),
          "Content-Type": key.endsWith(".json") ? "application/json" :
            key.endsWith(".tar.gz") ? "application/gzip" : "application/octet-stream",
          "Cache-Control": pointer ? "no-store" : "public, max-age=31536000, immutable",
        },
        body: new Uint8Array(data),
      })
      await response.body?.cancel()
      if (response.status === 412) return false
      if (response.status !== 200) throw new Error(`Cannot publish ${key} (HTTP ${response.status})`)
      return true
    },
  }
}

// Never probe a release bucket. Only remove a unique key we created ourselves.
export async function probeStorage(account: string, id: string, secret: string, bucket: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,56}-test$/.test(bucket) || bucket === DESKTOP_BUNDLE_BUCKET) {
    throw new Error("Use a disposable bucket ending in -test")
  }
  return checkConditions(connect(account, id, secret, bucket))
}

async function checkConditions(storage: MaintenanceStorage) {
  const key = `probe/${randomUUID()}/latest.json`
  const a = Buffer.from('{"value":1}'), b = Buffer.from('{"value":2}')
  if (await storage.read(key, 128) || !await storage.put(key, a, null)) throw new Error("Probe key unavailable")
  try {
    const first = await storage.read(key, 128)
    if (!first?.data.equals(a) || await storage.put(key, b, null)) throw new Error("Create-only check failed")
    if (!await storage.put(key, b, first.etag) || await storage.put(key, a, first.etag)) throw new Error("ETag check failed")
    const second = await storage.read(key, 128)
    if (!second?.data.equals(b) || second.etag === first.etag) throw new Error("Unexpected replacement bytes")
    // Both publishers observed the same head. Wait for BOTH writes before
    // reading or cleaning up, even when a transport error loses one reply.
    const candidates = [Buffer.from('{"value":3}'), Buffer.from('{"value":4}')]
    const outcomes = await Promise.allSettled(candidates.map(body => storage.put(key, body, second.etag)))
    const won = outcomes.map(result => result.status === "fulfilled" && result.value)
    if (outcomes.some(result => result.status === "rejected") || won.filter(Boolean).length !== 1) {
      throw new Error("Expected exactly one conditional publisher to succeed")
    }
    const last = await storage.read(key, 128)
    if (!last?.data.equals(candidates[won.indexOf(true)]) || last.etag === second.etag) throw new Error("Unexpected final bytes")
  } finally {
    await storage.remove(key)
  }
  if (await storage.read(key, 128)) throw new Error("Probe cleanup failed")
}
