// Cache key half #2: a digest of WHAT the user asked for. Together with the
// freshness key (what the project currently contains) it decides whether a
// cached per-project export can be reused. `useCache` is excluded — toggling
// the reuse checkbox must not invalidate the thing it wants to reuse.

import type { EgressOptions } from "./types"

/**
 * Folded into every options hash so bumping it invalidates EVERY cached
 * per-project zip at once. Bump when an engine fix changes the bytes produced
 * for identical inputs — v2: the zero-audio fix (pre-v2 zips were assembled
 * from cells that never carried attachments, so audio modes cached empty).
 * v3 — AQU-2488 (review, Nov 9): every audio shape is now written as Play
 * plays the file (its own Timing, every track, every piece, new names and a
 * manifest.csv). A zip cached before that must never be handed out again,
 * even for a project nobody has edited since.
 * v4 — AQU-2488 (second review, Nov 9): stems are their recordings unless
 * they would pass full scale, a file loud from its first sample is no longer
 * clipped, a Clips list has one row per file (also_lines, shared-lines.csv),
 * and two files that share a name get a folder each.
 * v5 — AQU-2488 (Sam, Nov 10): every manifest.csv has one clock (its four
 * source_* columns are gone), and a file of one voice that would pass full
 * scale is turned down whole, by one amount its rows state.
 * v6 — Sam, Dec 5 (question 245): in a file of one voice, a take with a
 * volume line is squashed as Play squashes it rather than turning the file
 * down, and its row says so.
 */
export const EGRESS_ENGINE_VERSION = 6

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource)
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("")
}

/** Deterministic JSON: object keys sorted recursively, arrays kept in order.
 *  Callers pre-sort arrays that are semantically sets (lanes, fileIds). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

/**
 * sha256 hex of the canonical JSON of (options minus useCache, sorted selected
 * fileIds for one project). Lanes are sorted too — lane checkbox order changes
 * zip entry order, not content, so it must not force a rebuild.
 */
export async function computeOptionsHash(
  options: EgressOptions,
  selectedFileIds: readonly string[],
): Promise<string> {
  const { useCache: _useCache, audioFormat, ...rest } = options
  const payload = {
    engineVersion: EGRESS_ENGINE_VERSION,
    options: {
      ...rest,
      lanes: [...rest.lanes].sort(),
      // AQU-1575: folded in only where it changes the bytes — WAV on separate
      // clips. Left out otherwise, so options saved before it existed (no
      // field), an explicit "original", and the modes that always write WAV
      // all keep the cache keys they already have.
      ...(audioFormat === "wav" && rest.audioMode === "separate-clips" ? { audioFormat } : {}),
    },
    fileIds: [...selectedFileIds].sort(),
  }
  return sha256Hex(new TextEncoder().encode(canonicalJson(payload)))
}
