/** Repair author. Never a real person, and never a validator. */
export const REPAIR_AUTHOR = "system-repair"

/** The only confirmation that turns a dry run into a write. */
export const WRITE_CONFIRMATION = "write to the database"

/** `^[1-4A-Z]{3} 1:1` or `1:1-2`. The group is the `\fr` label. */
export const VERSE_REF = /^[1-4A-Z]{3} (\d+:\d+(?:-\d+)?)$/

export interface LiveCell {
  org_name: string | null
  project_name: string
  project_id: string
  lane_id: string
  lane_language?: string | null
  lang_code?: string | null
  lane_name?: string | null
  file_id: string
  cell_id: string
  canonical_ref?: string | null
  validated?: number | string | null
  live_event_id: string
  live_seq?: number | string | null
  value?: string | null
  value_html?: string | null
  metadata?: unknown
}

export interface FootnoteEvent {
  id: string
  project_id: string
  file_id: string
  cell_id: string
  server_seq?: number | string | null
  author?: string | null
  lane_id?: string | null
  target_lang?: string | null
  value?: string | null
  value_html?: string | null
  res_lane?: string | null
}

export interface LaneRow {
  project_id: string
  id: string
  role: string
  name?: string | null
  lang_code?: string | null
  language?: string | null
  legacy_tag?: string | null
  position?: number | null
  archived_at?: string | null
  created_at?: string | null
}

export interface HistRow {
  id: string
  project_id: string
  file_id: string
  cell_id: string
  server_seq?: number | string | null
  author?: string | null
  client_ts?: number | string | null
  prov?: string | null
  lane_id?: string | null
  target_lang?: string | null
  has_f?: boolean | string | null
  has_df?: boolean | string | null
  ai?: boolean | string | null
}

export interface RefRow {
  project_id: string
  file_id: string
  cell_id: string
  canonical_ref?: string | null
  file_name?: string | null
}

export type RepairAction = "copy" | "convert" | "review"

export interface ClassifiedHit {
  key: [string, string, string, string]
  cases: string[]
  action: RepairAction
  src: string | null
  src_match: number | null
  stray: boolean
  lost_ev: string | null
}

/** One row of hits.csv. Strings, as a CSV reader returns them. */
export interface HitRow {
  org_name: string
  project_name: string
  project_id: string
  lane_id: string
  lane_language: string
  lane_name: string
  archived_duplicate_lanes: string
  file_id: string
  file_name: string
  cell_id: string
  canonical_ref: string
  validated: string
  cases: string
  action: string
  copy_event_id: string
  copy_wording_match: string
  value_html_null: string
  lost_note_source_event: string
  note_dropped_by_commit: string
  dropped_by_human: string
  repair_needed: string
}

export const HIT_COLUMNS: (keyof HitRow)[] = [
  "org_name",
  "project_name",
  "project_id",
  "lane_id",
  "lane_language",
  "lane_name",
  "archived_duplicate_lanes",
  "file_id",
  "file_name",
  "cell_id",
  "canonical_ref",
  "validated",
  "cases",
  "action",
  "copy_event_id",
  "copy_wording_match",
  "value_html_null",
  "lost_note_source_event",
  "note_dropped_by_commit",
  "dropped_by_human",
  "repair_needed",
]

export type PlanStatus = "planned" | "skip" | "review"

export interface PlanEntry {
  project_id: string
  file_id: string
  cell_id: string
  lane_id: string
  org: string
  project: string
  ref: string
  action: string
  cases: string
  lane_tag: string
  scan_event_id: string
  scan_value: string | null
  scan_value_html: string | null
  file_name?: string
  status: PlanStatus
  category?: string
  reason?: string
  restore_text?: string
  new_value?: string
  src_value?: string | null
  keep_validation?: boolean
  meaning_unchanged?: boolean | null
  prior_validated?: number
}

export interface SnapshotRow {
  project_id: string
  file_id: string
  cell_id: string
  lane_id: string
  event_id: string | null
  source_event_id: string | null
  source_head_event_id: string | null
  value: string | null
  value_html: string | null
  validated: number | string | null
  endorsement_count: number | string | null
  last_editor: string | null
  word_count: number | string | null
  content_hash: string | null
  last_edit_at: number | string | null
  lane_tag: string | null
  lane_archived_at: string | null
}

export const SNAPSHOT_COLUMNS: (keyof SnapshotRow)[] = [
  "project_id",
  "file_id",
  "cell_id",
  "lane_id",
  "event_id",
  "source_event_id",
  "source_head_event_id",
  "value",
  "value_html",
  "validated",
  "endorsement_count",
  "last_editor",
  "word_count",
  "content_hash",
  "last_edit_at",
  "lane_tag",
  "lane_archived_at",
]

export interface LiveHead {
  event_id: string
  value: string | null
  value_html: string | null
  last_editor: string | null
  validated: number
  endorsement_count: number
  src: string | null
  lane_role: string | null
  lane_archived_at: string | null
  lane_tag: string
  ntarget: number
  vals_total: number
}

export const HUMAN_REVIEW_COLUMNS = [
  "org",
  "cell link",
  "reason for review",
  "flag source",
  "restore footnote",
  "footnote text to restore",
] as const

export const REVIEW_LIST_COLUMNS = [
  "org_name",
  "project_name",
  "project_id",
  "file_id",
  "file_name",
  "cell_id",
  "lane_id",
  "canonical_ref",
  "source",
  "review_reason",
  "footnote_to_restore",
] as const
