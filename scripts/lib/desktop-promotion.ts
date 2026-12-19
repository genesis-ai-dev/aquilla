import { createHash } from "node:crypto"
import { parseUpdaterManifest, REQUIRED_PLATFORMS } from "./desktop-release"

function parts(version: string): number[] {
  const values = version.split(".").map(Number)
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) || !values.every(Number.isSafeInteger)) {
    throw new Error("Invalid desktop version")
  }
  return values
}

// The release verifier checks signatures before native promotion. Confirm that
// the public, promoted updater still offers all required platforms at this floor.
export function checkFloor(minimum: string, json: string) {
  const manifest = parseUpdaterManifest(json)
  const floor = parts(minimum)
  const current = parts(manifest.version)
  for (let i = 0; i < floor.length; i++) {
    if (current[i] < floor[i]) throw new Error("Required desktop version is unavailable")
    if (current[i] > floor[i]) break
  }
  for (const platform of REQUIRED_PLATFORMS) {
    const file = manifest.platforms[platform]
    const releaseAsset = /^https:\/\/api\.github\.com\/repos\/genesis-ai-dev\/aquilla\/releases\/assets\/[1-9]\d*$/
    if (!file?.signature.trim() || !releaseAsset.test(file.url)) {
      throw new Error(`Missing promoted desktop update for ${platform}`)
    }
  }
}

export async function verifyDistribution(response: Response, size: number, sha256: string) {
  if (response.status !== 200 || !response.body) throw new Error("Desktop archive is unavailable")
  const hash = createHash("sha256")
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > size) throw new Error("Oversized desktop archive")
    hash.update(chunk)
  }
  if (bytes !== size || hash.digest("hex") !== sha256) throw new Error("Desktop archive mismatch")
}
