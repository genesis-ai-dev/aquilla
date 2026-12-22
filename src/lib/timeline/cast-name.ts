// The character a line names itself, and several cameras as one. Pure, with
// no app types beyond the camera, so the dub conversion script can share it
// (COMEANDSEE batch 2, M3). Re-exported from cue-character.ts.

import type { CameraState } from "@/lib/sync/cells-read-types"

/**
 * The character the CELL ITSELF names — `metadata.cast_name`, as written by the
 * character sheet's `cast.assign` event. Exported (AQU-1018) because the editor
 * row's corner label needs the same answer this module already computes, and a
 * second copy of the typeof/empty-string guard is exactly the kind that ends up
 * one arm behind.
 */
export const ownCastName = (cell: { metadata?: Record<string, unknown> | null }): string | null =>
  cell.metadata && typeof cell.metadata.cast_name === "string" && cell.metadata.cast_name !== ""
    ? cell.metadata.cast_name
    : null

/** One state, or `mixed` when they disagree. Undefined when none are known. */
export function mergeCamera(states: readonly (CameraState | undefined)[]): CameraState | undefined {
  const known = [...new Set(states.filter((s): s is CameraState => Boolean(s)))]
  if (known.length === 0) return undefined
  return known.length === 1 ? known[0] : "mixed"
}

