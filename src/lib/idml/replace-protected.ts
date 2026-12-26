// AQU-2923 — find/replace inside a protected IDML cell, repairing a target
// that an earlier repetition auto-fill corrupted.
//
// `replaceProtectedIdmlText` refuses a cell whose stored target does not
// validate against its own source, which is right: it will not rewrite
// protected anchors it cannot account for. But every cell a propagation filled
// before this fix is in exactly that state, and the only thing still correct
// about it is its plain translation. So a refusal is retried once on a target
// rebuilt from the cell's own source contract and that plain text — the
// ticket's "repair what is already written", done per cell on the write path,
// as a normal commit. A cell that cannot be rebuilt mechanically is reported
// to the user and left alone.

import {
  idmlPlainMatchesTranslation,
  replaceProtectedIdmlText,
  type ProtectedIdmlSnapshot,
} from "./protected-html"
import { idmlTargetIsPreview } from "./preview-segment"
import { repairInvalidIdmlTargetHtml } from "./repair-invalid-target"
import { rebuiltIdmlTargetHtml } from "./repetition-fill"

export interface ReplaceableIdmlCell {
  readonly id: string
  readonly originalHtml?: string
  readonly translatedHtml?: string
  /** The cell's plain translation — what a corrupted target still holds. */
  readonly translated: string
  readonly metadata?: Record<string, unknown> | null
}

/**
 * The cell's new `value`/`valueHtml`, or undefined when the replacement cannot
 * be made safely. Never throws: one cell's refusal must not take a whole
 * Find & replace batch or rule sweep down with it.
 */
export function replaceInIdmlCell(
  cell: ReplaceableIdmlCell,
  find: string,
  replacement: string,
  expectedPlain?: string,
): ProtectedIdmlSnapshot | undefined {
  // An unplaced preview carries an empty-slot shell while `cell.translated`
  // holds the words. Running `replaceProtectedIdmlText` directly on that empty
  // shell would replace against "" and wipe `value` when `expectedPlain` is
  // absent; rebuild on the cell's own contract first.
  const isUnplacedPreview =
    cell.translated.trim().length > 0
    && idmlTargetIsPreview(cell.translatedHtml, cell.metadata)
  if (!isUnplacedPreview) {
    try {
      return replaceProtectedIdmlText(cell, find, replacement, expectedPlain)
    } catch (error) {
      return replaceAfterRebuild(cell, find, replacement, expectedPlain, error)
    }
  }
  return replaceAfterRebuild(cell, find, replacement, expectedPlain)
}

function replaceAfterRebuild(
  cell: ReplaceableIdmlCell,
  find: string,
  replacement: string,
  expectedPlain: string | undefined,
  initialError?: unknown,
): ProtectedIdmlSnapshot | undefined {
  const repaired = repairInvalidIdmlTargetHtml(cell)?.valueHtml
    ?? rebuiltIdmlTargetHtml(cell, cell.translated)
  if (!repaired || repaired === cell.translatedHtml) {
    console.warn("[idml] replacement blocked for", cell.id, initialError ?? "unplaced preview cannot be rebuilt")
    return undefined
  }
  try {
    // `expectedPlain` was computed from the plain text the corrupted or
    // unplaced cell held, which has no newline for a protected token the
    // rebuilt paragraph restores. So the cross-boundary guard is applied here
    // instead, with the app's own equality rule for IDML plain text
    // (`idmlPlainMatchesTranslation`), which ignores trailing newlines.
    const snapshot = replaceProtectedIdmlText(
      { ...cell, translatedHtml: repaired },
      find,
      replacement,
    )
    if (expectedPlain !== undefined && !idmlPlainMatchesTranslation(snapshot.value, expectedPlain)) {
      console.warn("[idml] repaired replacement crossed a boundary for", cell.id)
      return undefined
    }
    return snapshot
  } catch (retryError) {
    console.warn("[idml] replacement blocked after repair for", cell.id, retryError)
    return undefined
  }
}
