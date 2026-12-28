// Human review list. The last column is `footnote text to restore`.

import { formatCsv } from "./csv"
import type { PlanEntry } from "./types"
import { HUMAN_REVIEW_COLUMNS, REVIEW_LIST_COLUMNS, VERSE_REF } from "./types"

const PLAIN: Record<string, (entry: PlanEntry) => string> = {
  non_import_note: (entry) => {
    const who = (entry.reason ?? "").split(" by ").slice(1).join(" by ").split(",")[0] || "someone"
    return `An earlier saved version of this verse had a footnote that was typed in Aquilla by ${who}, not brought over from the original Codex project, so the system will not restore it automatically. The system paused so a translator’s decision is not undone without your OK. The footnote text that would be restored is in the last column.`
  },
  human_removed_note: (entry) => {
    const who = (entry.reason ?? "").split(" by ").pop() || "a later edit"
    return `An earlier saved version of this verse had a footnote, but a later edit by ${who} saved the verse without it, so the footnote may have been deleted on purpose or by accident. The system paused so a translator’s decision is not undone without your OK.`
  },
  repair_check_failed: (entry) =>
    "The automatic fix built a new version of this footnote, but it failed a safety check (" +
    (entry.reason ?? "").replace("repair check failed: ", "") +
    "), so nothing was written. Please check the footnote by hand.",
  other: (entry) => entry.reason || "Held for a person to check.",
}

export function cellLink(entry: Pick<PlanEntry, "project_id" | "file_id" | "cell_id" | "lane_id">, origin = "https://aquilla.app"): string {
  const lane = entry.lane_id.slice(0, 8)
  return `${origin}/project/${entry.project_id}/editor/file/${entry.file_id}?cellId=${entry.cell_id}&lane=${lane}&flash=1`
}

export function humanReviewCsv(plan: readonly PlanEntry[], origin = "https://aquilla.app"): string {
  const rows = plan
    .filter((entry) => entry.status === "review")
    .map((entry) => ({
      org: entry.org,
      "cell link": cellLink(entry, origin),
      "reason for review": (PLAIN[entry.category ?? "other"] ?? PLAIN.other!)(entry),
      "flag source": "Held back during automatic repair",
      "restore footnote": "FALSE",
      "footnote text to restore": entry.restore_text ?? "",
    }))
  return formatCsv(HUMAN_REVIEW_COLUMNS, rows)
}

export function reviewListCsv(plan: readonly PlanEntry[], sourceLabel: string): string {
  const rows = plan
    .filter((entry) => entry.status === "review")
    .map((entry) => ({
      org_name: entry.org,
      project_name: entry.project,
      project_id: entry.project_id,
      file_id: entry.file_id,
      file_name: entry.file_name ?? "",
      cell_id: entry.cell_id,
      lane_id: entry.lane_id,
      canonical_ref: entry.ref,
      source: sourceLabel,
      review_reason: entry.reason ?? "",
      footnote_to_restore: entry.restore_text ?? "",
    }))
  return formatCsv(REVIEW_LIST_COLUMNS, rows)
}

/** Verse label inside a canonical ref, or null when the ref is not `GEN 1:1`. */
export function verseLabel(ref: string | null | undefined): string | null {
  return VERSE_REF.exec(ref ?? "")?.[1] ?? null
}
