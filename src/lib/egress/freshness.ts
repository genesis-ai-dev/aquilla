// Cache key half #1: digests of what the project currently contains. The base
// digest comes from one cheap fetchProjectFiles call — commits bump their
// file's lastEditAt, imports/deletes change the id set, renames change the
// name, and validate/unvalidate moves approvedCount. Audio mutations (attach,
// trim, take select) do NOT move any files-projection field, so the
// orchestrator folds a separate digest of the per-file audio-attachments
// listings (computeAudioFreshness) — and of the export-relevant settings
// (computeSettingsFreshness) — into the final key via combineFreshness.

import type { FileSummary } from "@/lib/sync/cells-read-types"
import { slotSelections, type AudioAttachmentOut, type FileAudioAttachmentsResponse } from "@/lib/sync/cell-audio-read-types"
import { canonicalJson } from "./options-hash"

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource)
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("")
}

/** sha256 hex over the sorted per-file lines — sorted so server-side recency
 *  reordering doesn't fake a content change. The name is JSON-quoted so a ":"
 *  inside it can't shift fields; it catches renames, and approvedCount catches
 *  validate/unvalidate flips that leave lastEditAt alone. */
export async function computeProjectFreshness(files: FileSummary[]): Promise<string> {
  const lines = files
    .map(
      (f) =>
        `${f.fileId}:${JSON.stringify(f.name)}:${f.lastEditAt}:${f.cellCount}:${f.approvedCount}:${f.filledCount}:${f.wordCount}`,
    )
    .sort()
  return sha256Hex(new TextEncoder().encode(lines.join("\n")))
}

/**
 * AQU-2488 (review, Nov 9): every field of a take that changes the audio an
 * export writes, now that Data egress writes each file as Play plays it: which
 * recording, what part of it, where it sits in both timings, how loud, how it
 * fades, which take it was cut from, which track it is on, and what the list
 * beside the audio says about it (its name, its approvals, original or dub).
 * The old digest held only the id, the trims and the voice, so dragging a take,
 * raising its volume or choosing another take on an added track replayed the
 * old mix.
 *
 * AQU-2668 / AQU-2664 (review, Dec 5): how loud a take plays is every field
 * the one gain rule reads (lib/audio/take-gain.ts): its volume LINE, bends
 * and all (a −40 dB duck on one word barely moves the stored gain_db), and
 * its evening out (the reading and the target it was evened to).
 */
function takeDigest(a: AudioAttachmentOut): unknown {
  return {
    url: a.url,
    slot: a.slot,
    voiceId: a.voiceId ?? null,
    durationMs: a.durationMs ?? null,
    trimStartMs: a.trimStartMs ?? null,
    trimEndMs: a.trimEndMs ?? null,
    targetOffsetMs: a.targetOffsetMs ?? null,
    recordingsOffsetMs: a.recordingsOffsetMs ?? null,
    gainDb: a.gainDb ?? null,
    gainPoints: a.gainPoints?.length ? a.gainPoints : null,
    loudnessLufs: a.loudnessLufs ?? null,
    truePeakDb: a.truePeakDb ?? null,
    evenTargetLufs: a.evenTargetLufs ?? null,
    fadeInMs: a.fadeInMs ?? null,
    fadeOutMs: a.fadeOutMs ?? null,
    pieceOf: a.pieceOf ?? null,
    role: a.role ?? null,
    label: a.label ?? null,
    validatorCount: a.validatorCount ?? null,
  }
}

/**
 * Stable digest of the per-file audio-attachments listings. Per cell: every
 * take with everything about it that shapes the export (`takeDigest`), and the
 * chosen take on EVERY track (not only the two main pointers) — every mutation
 * that changes exported audio moves it, while files-projection fields don't.
 */
export async function computeAudioFreshness(
  listings: ReadonlyMap<string, FileAudioAttachmentsResponse>,
): Promise<string> {
  const lines: string[] = []
  for (const [fileId, listing] of listings) {
    for (const [cellId, cell] of Object.entries(listing.cells)) {
      const attachments = Object.entries(cell.attachments)
        .map(([audioId, a]) => `${JSON.stringify(audioId)}=${canonicalJson(takeDigest(a))}`)
        .sort()
        .join(";")
      const chosen = canonicalJson(slotSelections(cell))
      lines.push(
        `${fileId}/${cellId}:${cell.selectedAudioId ?? ""}:${cell.selectedGeneratedVoiceAudioId ?? ""}:${chosen}:${attachments}`,
      )
    }
  }
  lines.sort()
  return sha256Hex(new TextEncoder().encode(lines.join("\n")))
}

/** Digest of export-relevant settings/selection context (ttsSettings cast,
 *  target lanes, selection languages) — these shape output bytes without ever
 *  touching the files projection. Canonical JSON, so key order is irrelevant. */
export async function computeSettingsFreshness(payload: unknown): Promise<string> {
  return sha256Hex(new TextEncoder().encode(canonicalJson(payload)))
}

/** AQU-2488 (second review, Nov 9): sha256 hex of any value's canonical JSON. */
export async function digestOf(value: unknown): Promise<string> {
  return sha256Hex(new TextEncoder().encode(canonicalJson(value)))
}

/** Fold component digests into the one freshnessKey stored in cache+manifest. */
export async function combineFreshness(parts: readonly string[]): Promise<string> {
  return sha256Hex(new TextEncoder().encode(parts.join("\n")))
}
