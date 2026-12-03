import { describe, expect, it } from "vitest"
import { buildPlan } from "./plan"
import type { FootnoteEvent, HitRow, LaneRow, LiveCell } from "./types"

const projectId = "proj-example"
const fileId = "file-example"
const cellId = "cell-example"
const laneId = "lane-example-0001"
const liveId = "evt-live"
const noteId = "evt-note"
const copied = String.raw`River text \f + \fr 1:1 \ft example note\f* continues.`

function hit(over: Partial<HitRow> = {}): HitRow {
  return {
    org_name: "Example Org",
    project_name: "Example Project",
    project_id: projectId,
    lane_id: laneId,
    lane_language: "Example",
    lane_name: "Example lane",
    archived_duplicate_lanes: "",
    file_id: fileId,
    file_name: "GEN.usfm",
    cell_id: cellId,
    canonical_ref: "GEN 1:1",
    validated: "1",
    cases: "lost-note",
    action: "copy",
    copy_event_id: noteId,
    copy_wording_match: "1.0",
    value_html_null: "no",
    lost_note_source_event: noteId,
    note_dropped_by_commit: "",
    dropped_by_human: "no",
    repair_needed: "yes",
    ...over,
  }
}

function lane(over: Partial<LaneRow> = {}): LaneRow {
  return { project_id: projectId, id: laneId, role: "target", legacy_tag: "ex", archived_at: null, ...over }
}

function noteEvent(author: string, value = copied): FootnoteEvent {
  return { id: noteId, project_id: projectId, file_id: fileId, cell_id: cellId, author, value }
}

function cell(over: Partial<LiveCell> = {}): LiveCell {
  return {
    org_name: "Example Org",
    project_name: "Example Project",
    project_id: projectId,
    lane_id: laneId,
    file_id: fileId,
    cell_id: cellId,
    canonical_ref: "GEN 1:1",
    validated: 1,
    live_event_id: liveId,
    value: "River text continues.",
    value_html: null,
    ...over,
  }
}

function planOf(rows: HitRow[], events: FootnoteEvent[], live = cell(), lanes = [lane()]) {
  return buildPlan({ hits: rows, live: [live], lanes, events })
}

describe("lost-note copies", () => {
  it("plans a legacy-import note and does not keep validation", () => {
    const [entry] = planOf([hit()], [noteEvent("legacy-import")])
    expect(entry).toMatchObject({
      status: "planned",
      action: "copy",
      keep_validation: false,
      meaning_unchanged: null,
      new_value: copied,
    })
  })

  it("accepts a wording match of 1 as well as 1.0", () => {
    const [entry] = planOf([hit({ copy_wording_match: "1" })], [noteEvent("legacy-import")])
    expect(entry?.status).toBe("planned")
  })

  it("holds a note written by anyone other than legacy-import", () => {
    const [entry] = planOf([hit()], [noteEvent("ada")])
    expect(entry).toMatchObject({
      status: "review",
      category: "non_import_note",
    })
    expect(entry?.reason).toContain("ada")
    expect(entry?.restore_text).toContain(String.raw`\f`)
  })

  it("lets a human removal win over a legacy-import author", () => {
    const [entry] = planOf(
      [hit({ dropped_by_human: "yes", note_dropped_by_commit: "evt-ada" })],
      [noteEvent("legacy-import")],
    )
    expect(entry).toMatchObject({ status: "review", category: "human_removed_note" })
  })

  it("does not plan a copy whose source still contains HTML", () => {
    const tagged = String.raw`River <em>text</em> \f + \fr 1:1 \ft example note\f* continues.`
    const [entry] = planOf([hit()], [noteEvent("legacy-import", tagged)])
    expect(entry?.status).toBe("review")
    expect(entry?.category).toBe("repair_check_failed")
    expect(entry?.new_value).toBeUndefined()
  })
})

describe("convert keep_validation", () => {
  const html = `<p>Example river text <sup class="footnote-marker" data-footnote="example note">1</sup> continues.</p>`

  it("keeps validation only when the convert leaves the meaning unchanged", () => {
    const [entry] = planOf(
      [hit({ action: "convert", cases: "codex-sup", copy_event_id: "", lost_note_source_event: "" })],
      [],
      cell({ value: "Example river text 1 continues.", value_html: html }),
    )
    expect(entry).toMatchObject({
      status: "planned",
      action: "convert",
      keep_validation: true,
      meaning_unchanged: true,
      new_value: String.raw`Example river text \f + \fr 1:1 \ft example note\f* continues.`,
    })
  })

  it("reviews an archived lane and does not plan a write", () => {
    const [entry] = planOf([hit()], [noteEvent("legacy-import")], cell(), [lane({ archived_at: "2020-01-01" })])
    expect(entry).toMatchObject({ status: "review", category: "other", reason: "lane archived" })
  })
})
