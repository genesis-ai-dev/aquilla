// AQU-1093/1096: CSV of the project plan.
//
// Replaces the file-breakdown export, which listed files with cell counts. The
// plan is what a manager actually reports on, so the export carries the same
// columns the board shows: what each unit is, where it stands, when it is due
// and how far along it is.

import type { PlanUnit, PlanUnitStatus } from "@/lib/plan/plan-status"
import {
  audioFileIds,
  planAudioTotal,
  planUnitLabel,
  planUnitStatus,
  textFileIds,
} from "@/lib/plan/plan-status"
import { progressPercent } from "./progress-percent"
import type { LaneDelivers } from "@/lib/lanes/lane-delivers"
import { neutralizeFormulaLeader } from "@/lib/export/exporters/csv-safety"

const HEADER = [
  "Unit",
  "Status",
  "Target date",
  "Marked done",
  "Marked done by",
  "Translated %",
  "Validated %",
  "Audio recorded %",
  "Audio validated %",
  "Last activity",
] as const

/**
 * Human-readable status, worded exactly as the board's English group headings
 * are worded, so a manager who sorts this column recognises the groups they
 * were just looking at. Plain literals and not i18n keys on purpose: the export
 * is a file that gets mailed on and opened by someone who never saw the board,
 * and a spreadsheet column is filtered on its text.
 *
 * Exhaustive by type, and that is the safety net. A status added to the union
 * and forgotten here would export an empty Status cell on every row it applied
 * to — a silence nobody reads as a bug — so the compiler refuses the build
 * until the new status is named. That is how AQU-1278's `nearly_complete`
 * announced itself.
 */
const STATUS_TEXT: Record<PlanUnitStatus, string> = {
  done: "Done",
  overdue: "Overdue",
  soon: "Due soon",
  nearly_complete: "Nearly complete",
  in_progress: "In progress",
  not_started: "Not started",
}

function escapeCell(raw: string): string {
  // AQU-2593: a unit label or a "done by" name that starts with a formula
  // character gets the shared spreadsheet guard before it is quoted.
  const value = neutralizeFormulaLeader(raw)
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

function pct(part: number, whole: number): string {
  return String(progressPercent(part, whole))
}

function isoDate(ms: number | null): string {
  return ms == null ? "" : new Date(ms).toISOString().slice(0, 10)
}

/** RFC 4180: CRLF line endings, quotes doubled inside quoted fields. */
export function planRowsToCsv(
  units: readonly PlanUnit[],
  now: number,
  recordsAudio = false,
  /** Media redesign slice 1: what the language delivers; see `textFileIds`. */
  delivers?: LaneDelivers | null,
): string {
  // AQU-1278: whether audio is EXPECTED is decided per file across the whole
  // export, the same way the board decides it. Omitting this set makes
  // `planUnitStatus` fall back to the row's own `audioCount`, which is right
  // for a lone pill and wrong for a listing: an unrecorded book inside a file
  // whose other books are dubbed would then be judged on its text alone and
  // exported as Nearly complete, while the board — counting the recordings it
  // is missing — still calls it In progress. The two surfaces have to say the
  // same word about the same row, or the export is the one that gets believed.
  // AQU-1954: and the language's "Records audio" switch with it.
  const audioFiles = audioFileIds(units, recordsAudio)
  // AQU-955: and the text set, for the same reason. Without it every book of
  // an audio-only project exports as Not started however much of it is
  // recorded — the export is what a PM forwards, so it has to say what the
  // board says.
  const textFiles = textFileIds(units, delivers)
  const rows = units.map((u) => [
    planUnitLabel(u),
    STATUS_TEXT[planUnitStatus(u, now, audioFiles, textFiles)],
    u.targetDate ?? "",
    isoDate(u.doneAt),
    u.doneBy ?? "",
    pct(u.filledCount, u.totalCount),
    pct(u.validatedCount, u.totalCount),
    // AQU-1278: against the cue sheet where the takes actually live, so the
    // export and the board agree on a dubbing project's percentage too.
    // AQU-1954: blank where the board draws no audio bar — a file nobody
    // records is not 0% recorded, it is not recorded work at all.
    audioFiles.has(u.fileId) ? pct(u.audioCount, planAudioTotal(u)) : "",
    audioFiles.has(u.fileId) ? pct(u.audioValidatedCount, planAudioTotal(u)) : "",
    isoDate(u.lastEditAt),
  ])
  return [HEADER, ...rows].map((row) => row.map((c) => escapeCell(String(c))).join(",")).join("\r\n")
}

export function planCsvFilename(projectName: string): string {
  const safe = projectName.trim().replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "project"
  return `${safe}-plan.csv`
}
