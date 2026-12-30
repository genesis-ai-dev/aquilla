// Reads the sources that are not in Postgres (`files.source_virtual`) for a
// maintenance script: the bucket the sync-worker of the same target writes.
import type { ManifestR2Bucket } from "../../db/shared/virtual-source-store"
import { R2Client } from "../../src/lib/migrate/r2-s3"

/** Points the reader at a stand-in on this machine, to try a script locally. */
const ENDPOINT_ENV = "R2_ENDPOINT"

/**
 * Undefined when there is nothing to read from: no R2 credentials, or a local
 * database with no stand-in. The caller leaves those files alone.
 *
 * `assertsProduction`: the operator passed --production, which is how a run
 * holding bare credentials says what they are.
 */
export function manifestBucket(
  env: Record<string, string | undefined>,
  assertsProduction: boolean,
): ManifestR2Bucket | undefined {
  const target = env.AQUILLA_NEON_TARGET?.trim()
  const endpoint = env[ENDPOINT_ENV]?.trim()
  if (endpoint) {
    // Counts written from a stand-in's sources are wrong counts anywhere real.
    if (assertsProduction || target !== "local") {
      throw new Error(`${ENDPOINT_ENV} is only for a local database (neon-target local). Unset it.`)
    }
    if (!["127.0.0.1", "localhost"].includes(new URL(endpoint).hostname)) {
      throw new Error(`${ENDPOINT_ENV} must be a server on this machine.`)
    }
  }
  const bucket = target === "dev" ? "aquilla-snapshots-dev"
    : target === "production" || endpoint ? "aquilla-snapshots"
    : undefined
  const accountId = env.R2_ACCOUNT_ID?.trim()
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim()
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim()
  if (!bucket || !accountId || !accessKeyId || !secretAccessKey) return undefined
  const client = new R2Client({ accountId, accessKeyId, secretAccessKey, ...(endpoint ? { endpoint } : {}) })
  return {
    get: async (key) => {
      const body = await client.getObject(bucket, key)
      return body === null ? null : { text: async () => body }
    },
  }
}
