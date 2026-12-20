import { createHash } from "node:crypto"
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

export function desktopStorage(account: string, accessKeyId: string, secretAccessKey: string): ReleaseStorage {
  if (!/^[a-f0-9]{32}$/.test(account) || !accessKeyId || !secretAccessKey) throw new Error("Missing desktop bucket credentials")
  const client = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto", retries: 0 })
  const base = `https://${account}.r2.cloudflarestorage.com/${DESKTOP_BUNDLE_BUCKET}/`
  const request = (key: string, init: RequestInit) => client.fetch(base + key, {
    ...init, redirect: "error", signal: AbortSignal.timeout(120_000),
  })
  return {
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
