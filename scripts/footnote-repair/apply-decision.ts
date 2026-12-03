// Pure apply decisions. Review rows are never a write. A repair that fails the
// checks is not written; it is listed as repair_check_failed. Validation is kept
// only for a convert that just passed meaning_unchanged.

import { autoReviewFailures, restoreText } from "./repair-rules"
import { normalizeValue } from "./textnorm"
import type { LiveHead, PlanEntry, SnapshotRow } from "./types"
import { REPAIR_AUTHOR, VERSE_REF, WRITE_CONFIRMATION } from "./types"

export interface WriteGateInput {
  writeFlag: boolean
  confirm: string | undefined
  /** FOOTNOTE_REPAIR_WRITE */
  repairWrite: string | undefined
  /** RW, the bundle's switch. It does not write by itself. */
  rw: string | undefined
}

/** Writes require the flag, the confirmation phrase, and an env switch. */
export function writesEnabled(gate: WriteGateInput): boolean {
  const envOn = gate.repairWrite === "1" || gate.rw === "1"
  return gate.writeFlag && gate.confirm === WRITE_CONFIRMATION && envOn
}

export function endpointMatches(actual: string | null | undefined, expected: string | null | undefined): boolean {
  const got = (actual ?? "").trim()
  const want = (expected ?? "").trim()
  return got.length > 0 && got === want
}

export interface PlanPartition {
  wouldWrite: PlanEntry[]
  skipped: PlanEntry[]
  review: PlanEntry[]
  /** Untagged lane whose grant preview is present. Skipped, never granted. */
  heldForGrant: PlanEntry[]
}

export function partitionPlan(plan: readonly PlanEntry[], grants: Record<string, unknown> | null): PlanPartition {
  const out: PlanPartition = { wouldWrite: [], skipped: [], review: [], heldForGrant: [] }
  for (const entry of plan) {
    if (entry.status === "review") out.review.push(entry)
    else if (entry.status === "skip") out.skipped.push(entry)
    else if (!entry.lane_tag && grants && grants[entry.project_id]) out.heldForGrant.push(entry)
    else if (entry.status === "planned") out.wouldWrite.push(entry)
    else out.skipped.push(entry)
  }
  return out
}

export type LiveDecision =
  | { kind: "skip"; category: string; reason: string }
  | { kind: "held"; category: string; reason: string }
  | { kind: "review"; category: string; reason: string; restoreText: string }
  | { kind: "write"; keepValidation: boolean; newValue: string }

/**
 * Second gate, on the live head. Does not write. `keepValidation` is true only
 * when this convert passed meaning_unchanged on the value about to be written.
 */
export function decideLive(entry: PlanEntry, head: LiveHead, snap: SnapshotRow | undefined): LiveDecision {
  if (!snap) return { kind: "skip", category: "precheck_mismatch", reason: "snapshot missing for this cell" }
  if (head.last_editor === REPAIR_AUTHOR) {
    return { kind: "skip", category: "precheck_mismatch", reason: "already repaired by system-repair" }
  }
  if (head.event_id !== entry.scan_event_id || head.event_id !== snap.event_id) {
    return { kind: "skip", category: "precheck_mismatch", reason: "cell head moved since scan (edited)" }
  }
  if (head.value !== entry.scan_value || head.value_html !== entry.scan_value_html) {
    return { kind: "skip", category: "precheck_mismatch", reason: "cell value changed since scan" }
  }
  if (head.src == null || head.src !== snap.source_head_event_id) {
    return { kind: "skip", category: "precheck_mismatch", reason: "source head changed since snapshot" }
  }
  if (head.lane_role !== "target" || head.lane_archived_at || head.lane_tag !== (entry.lane_tag || "")) {
    return { kind: "skip", category: "precheck_mismatch", reason: "lane changed / archived" }
  }
  if (!head.ntarget) {
    return { kind: "held", category: "new_lane", reason: "NEWLANE: project has no target lane; write would create a bridge lane" }
  }
  const newValue = normalizeValue(entry.new_value ?? "")
  const ref = VERSE_REF.exec(entry.ref || "")
  const failures = autoReviewFailures({
    newValue,
    action: entry.action,
    ref: ref?.[1] ?? null,
    beforeValue: head.value ?? "",
    beforeHtml: head.value_html ?? "",
    srcValue: entry.action === "copy" ? entry.src_value : null,
  })
  if (failures.length) {
    return {
      kind: "review",
      category: "repair_check_failed",
      reason: "repair check failed: " + failures.join(" | "),
      restoreText: restoreText({
        value: head.value,
        valueHtml: head.value_html,
        srcValue: entry.src_value,
        ref: ref?.[1] ?? null,
      }),
    }
  }
  // A convert only reaches here when meaning_unchanged passed. A copy adds a note, so it resets validation.
  return { kind: "write", keepValidation: entry.action === "convert", newValue }
}
