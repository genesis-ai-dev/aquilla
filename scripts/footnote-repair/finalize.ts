// Turn classified hits into the hits.csv rows the planner reads. No database access.

import type { FootnoteEvent, HistRow, HitRow, LaneRow, LiveCell, RefRow, ClassifiedHit } from "./types"

const CASES = ["codex-sup", "split-fields", "unclosed", "lost-note"] as const

function keyOf(parts: readonly string[]): string {
  return parts.join("\0")
}

function flag(value: boolean | string | null | undefined): boolean {
  return value === true || value === "t" || value === "true"
}

function human(row: HistRow): boolean {
  return (
    row.author !== "system" &&
    row.author !== "anonymous" &&
    row.author != null &&
    !(row.prov ?? "").includes('"origin": "agent"') &&
    !flag(row.ai)
  )
}

export interface FinalizeInput {
  hits: ClassifiedHit[]
  live: LiveCell[]
  refs: RefRow[]
  lanes: LaneRow[]
  events: FootnoteEvent[]
  hist: HistRow[]
}

export function finalize(input: FinalizeInput): HitRow[] {
  const live = new Map<string, LiveCell>()
  for (const cell of input.live) {
    live.set(keyOf([cell.project_id, cell.file_id, cell.cell_id, cell.lane_id]), cell)
  }
  const refs = new Map<string, RefRow>()
  for (const ref of input.refs) refs.set(keyOf([ref.project_id, ref.file_id, ref.cell_id]), ref)
  const events = new Map(input.events.map((event) => [event.id, event]))
  const lanes = new Map(input.lanes.map((lane) => [keyOf([lane.project_id, lane.id]), lane]))
  const bytag = new Map<string, string>()
  for (const lane of input.lanes) {
    if (lane.role !== "target") continue
    // NULL legacy_tag is a different key from '', matching the Python tuple.
    const tag = lane.legacy_tag == null ? "\0null" : lane.legacy_tag
    const key = keyOf([lane.project_id, tag])
    if (!bytag.has(key)) bytag.set(key, lane.id)
  }
  const hist = new Map<string, HistRow[]>()
  for (const row of input.hist) {
    const lane = row.lane_id || bytag.get(keyOf([row.project_id, row.target_lang ?? ""])) || ""
    const key = keyOf([row.project_id, row.file_id, row.cell_id, lane])
    const list = hist.get(key)
    const normalized = { ...row, has_f: flag(row.has_f), has_df: flag(row.has_df), ai: flag(row.ai) }
    if (list) list.push(normalized)
    else hist.set(key, [normalized])
  }
  for (const list of hist.values()) list.sort((a, b) => Number(a.server_seq ?? 0) - Number(b.server_seq ?? 0))

  const rows: HitRow[] = []
  for (const hit of input.hits) {
    const k = hit.key
    const cell = live.get(keyOf(k))
    const lane = lanes.get(keyOf([k[0], k[3]]))
    if (!cell) throw new Error(`finalize: live cell missing for ${k.join("/")}`)
    if (!lane) throw new Error(`finalize: lane missing for ${k[3]}`)
    const ref = refs.get(keyOf(k.slice(0, 3)))
    const validated = Number(cell.validated || 0)
    let dropped = ""
    let droppedHuman = ""
    if (hit.lost_ev) {
      const lost = events.get(hit.lost_ev)
      const isf = lost ? `${lost.value ?? ""}${lost.value_html ?? ""}`.includes("\\f") : false
      let after = false
      for (const row of hist.get(keyOf(k)) ?? []) {
        if (row.id === hit.lost_ev) {
          after = true
          continue
        }
        const stillHas = isf ? flag(row.has_f) : flag(row.has_df) || flag(row.has_f)
        if (after && !stillHas) {
          dropped = `${row.id} by ${row.author}`
          droppedHuman = human(row) ? "yes" : "no"
          break
        }
      }
    }
    const htmlNull = cell.value_html == null
    let repair: string
    if (hit.action === "copy") {
      repair = `SetTranslation value = valueHtml = exact value of event ${hit.src} (raw USFM; do not use its valueHtml)`
      if (hit.src_match != null && hit.src_match < 1) {
        repair += `; WARNING verse wording differs from that event (similarity ${hit.src_match}) - merge note into current wording instead of blind copy`
      }
    } else if (hit.action === "convert") {
      repair = "Rebuild raw USFM \\f + \\fr REF \\ft <data-footnote body>\\f* at the sup position, drop the stray digit and <sup>, set value = valueHtml"
    } else if (hit.cases.includes("unclosed")) {
      repair = "Manual review: \\f opened without \\f*; note text must be recovered by a person"
    } else if (hit.cases.includes("split-fields") && htmlNull) {
      repair = "Review: full note is in value but valueHtml is NULL; likely fix is valueHtml = value (no older event to copy)"
    } else if (hit.cases.includes("split-fields")) {
      repair = "Review: note differs between value and valueHtml and no older event holds it; a person must pick the right field"
    } else {
      repair = "Review: stray digit / note text gone from history"
    }
    if (validated) {
      repair +=
        hit.action === "convert"
          ? `; keeps validation if the note meaning is unchanged (validated=${validated}; plan decides)`
          : `; resets validation (validated=${validated})`
    }
    rows.push({
      org_name: cell.org_name || "(no org)",
      project_name: cell.project_name,
      project_id: k[0],
      lane_id: k[3],
      lane_language: cell.lane_language || cell.lang_code || "",
      lane_name: cell.lane_name || "",
      archived_duplicate_lanes: duplicateLanes(input.lanes, k[0], k[3]).join(";"),
      file_id: k[1],
      file_name: ref?.file_name || "",
      cell_id: k[2],
      canonical_ref: cell.canonical_ref || ref?.canonical_ref || "",
      validated: String(validated),
      cases: hit.cases.join("+"),
      action: hit.action,
      copy_event_id: hit.action === "copy" ? hit.src ?? "" : "",
      copy_wording_match: hit.action === "copy" && hit.src_match != null ? String(hit.src_match) : "",
      value_html_null: htmlNull ? "yes" : "",
      lost_note_source_event: hit.lost_ev ?? "",
      note_dropped_by_commit: dropped,
      dropped_by_human: droppedHuman,
      repair_needed: repair,
    })
  }
  rows.sort((a, b) =>
    a.org_name.localeCompare(b.org_name) ||
    a.project_name.localeCompare(b.project_name) ||
    a.canonical_ref.localeCompare(b.canonical_ref) ||
    a.cell_id.localeCompare(b.cell_id),
  )
  return rows
}

function duplicateLanes(lanes: LaneRow[], projectId: string, laneId: string): string[] {
  const me = lanes.find((lane) => lane.project_id === projectId && lane.id === laneId)
  if (!me) return []
  const names = new Set([me.name ?? "", me.language ?? ""].map((s) => s.trim().toLowerCase()).filter(Boolean))
  return lanes
    .filter((lane) => {
      if (lane.project_id !== projectId || lane.role !== "target" || !lane.archived_at || lane.id === laneId) return false
      const theirs = new Set(
        [lane.name ?? "", lane.language ?? "", lane.legacy_tag ?? ""].map((s) => s.trim().toLowerCase()).filter(Boolean),
      )
      for (const name of names) if (theirs.has(name)) return true
      return false
    })
    .map((lane) => lane.id)
}

interface Bucket {
  projects: Set<string>
  cells: number
  validated: number
  copy: number
  convert: number
  review: number
  human_drop: number
  html_null: number
  dups: Set<string>
  cases: Record<(typeof CASES)[number], number>
}

function emptyBucket(): Bucket {
  return {
    projects: new Set(),
    cells: 0,
    validated: 0,
    copy: 0,
    convert: 0,
    review: 0,
    human_drop: 0,
    html_null: 0,
    dups: new Set(),
    cases: { "codex-sup": 0, "split-fields": 0, unclosed: 0, "lost-note": 0 },
  }
}

function add(bucket: Bucket, row: HitRow): void {
  bucket.projects.add(row.project_id)
  bucket.cells += 1
  if (row.validated !== "0" && row.validated !== "") bucket.validated += 1
  if (row.action === "copy" || row.action === "convert" || row.action === "review") bucket[row.action] += 1
  for (const name of row.cases.split("+")) {
    if (name in bucket.cases) bucket.cases[name as (typeof CASES)[number]] += 1
  }
  if (row.dropped_by_human === "yes") bucket.human_drop += 1
  if (row.value_html_null === "yes") bucket.html_null += 1
  if (row.archived_duplicate_lanes) {
    bucket.dups.add(`${row.project_name}: live ${row.lane_id} vs archived ${row.archived_duplicate_lanes}`)
  }
}

/** Org and project rollups written beside hits.csv. */
export function totalsCsv(rows: HitRow[]): { org: string; project: string } {
  const orgHeader = [
    "org_name", "projects_affected", "cells", "validated_ne_0", "copy", "convert", "review",
    ...CASES, "lost_note_dropped_by_human", "split_fields_value_html_null", "duplicate_lane_notes",
  ]
  const projectHeader = [
    "org_name", "project_name", "project_id", "lane_id", "cells", "validated_ne_0", "copy", "convert", "review",
    ...CASES, "lost_note_dropped_by_human", "archived_duplicate_lanes", "repair_needed",
  ]
  const orgs = new Map<string, Bucket>()
  const projects = new Map<string, { row: HitRow; bucket: Bucket }>()
  for (const row of rows) {
    const org = orgs.get(row.org_name) ?? emptyBucket()
    add(org, row)
    orgs.set(row.org_name, org)
    const pkey = [row.org_name, row.project_name, row.project_id, row.lane_id].join("\0")
    const project = projects.get(pkey) ?? { row, bucket: emptyBucket() }
    add(project.bucket, row)
    projects.set(pkey, project)
  }
  const orgLines = [orgHeader.join(",")]
  const sortedOrgs = [...orgs.entries()].sort((a, b) => b[1].cells - a[1].cells || a[0].localeCompare(b[0]))
  for (const [name, bucket] of sortedOrgs) orgLines.push(orgLine(name, bucket))
  if (rows.length) {
    const all = emptyBucket()
    for (const bucket of orgs.values()) {
      all.cells += bucket.cells
      all.validated += bucket.validated
      all.copy += bucket.copy
      all.convert += bucket.convert
      all.review += bucket.review
      all.human_drop += bucket.human_drop
      all.html_null += bucket.html_null
      for (const name of CASES) all.cases[name] += bucket.cases[name]
    }
    const projectsAffected = new Set(rows.map((row) => row.project_id)).size
    orgLines.push(
      [
        "ALL ORGS", projectsAffected, all.cells, all.validated, all.copy, all.convert, all.review,
        ...CASES.map((name) => all.cases[name]), all.human_drop, all.html_null, "",
      ].join(","),
    )
  }
  const projectLines = [projectHeader.join(",")]
  const sortedProjects = [...projects.values()].sort(
    (a, b) => a.row.org_name.localeCompare(b.row.org_name) || b.bucket.cells - a.bucket.cells,
  )
  for (const { row, bucket } of sortedProjects) {
    const parts: string[] = []
    if (bucket.copy) parts.push(`${bucket.copy} copy (restore older event value to both fields)`)
    if (bucket.convert) parts.push(`${bucket.convert} convert (sup->raw USFM)`)
    if (bucket.review) parts.push(`${bucket.review} review (no write)`)
    if (bucket.validated) parts.push(`${bucket.validated} validated cells (copy resets sign-off; convert keeps it when note meaning is unchanged)`)
    if (bucket.human_drop) parts.push(`${bucket.human_drop} note drops by a human - confirm intent`)
    projectLines.push(
      [
        csv(row.org_name), csv(row.project_name), row.project_id, row.lane_id, bucket.cells, bucket.validated,
        bucket.copy, bucket.convert, bucket.review, ...CASES.map((name) => bucket.cases[name]),
        bucket.human_drop, csv([...bucket.dups].sort().join(" | ")), csv(parts.join("; ")),
      ].join(","),
    )
  }
  return { org: orgLines.join("\n") + "\n", project: projectLines.join("\n") + "\n" }
}

function orgLine(name: string, bucket: Bucket): string {
  return [
    csv(name), bucket.projects.size, bucket.cells, bucket.validated, bucket.copy, bucket.convert, bucket.review,
    ...CASES.map((c) => bucket.cases[c]), bucket.human_drop, bucket.html_null,
    csv([...bucket.dups].sort().join(" | ")),
  ].join(",")
}

function csv(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}
