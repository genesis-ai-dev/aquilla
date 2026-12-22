import { describe, expect, it } from "vitest"
import { decideLive, endpointMatches, partitionPlan, writesEnabled } from "./apply-decision"
import type { LiveHead, PlanEntry, SnapshotRow } from "./types"

const converted = String.raw`Example river text \f + \fr 1:1 \ft example note\f* continues.`

function entry(over: Partial<PlanEntry> = {}): PlanEntry {
  return {
    project_id: "proj-example",
    file_id: "file-example",
    cell_id: "cell-example",
    lane_id: "lane-example-0001",
    org: "Example Org",
    project: "Example Project",
    ref: "GEN 1:1",
    action: "convert",
    cases: "codex-sup",
    lane_tag: "ex",
    scan_event_id: "evt-live",
    scan_value: "Example river text 1 continues.",
    scan_value_html: `<p>Example river text <sup class="footnote-marker" data-footnote="example note">1</sup> continues.</p>`,
    status: "planned",
    new_value: converted,
    keep_validation: true,
    ...over,
  }
}

function head(row: PlanEntry, over: Partial<LiveHead> = {}): LiveHead {
  return {
    event_id: row.scan_event_id,
    value: row.scan_value,
    value_html: row.scan_value_html,
    last_editor: "ada",
    validated: 1,
    endorsement_count: 2,
    src: "src-head",
    lane_role: "target",
    lane_archived_at: null,
    lane_tag: row.lane_tag,
    ntarget: 1,
    vals_total: 2,
    ...over,
  }
}

function snap(row: PlanEntry): SnapshotRow {
  return {
    project_id: row.project_id,
    file_id: row.file_id,
    cell_id: row.cell_id,
    lane_id: row.lane_id,
    event_id: row.scan_event_id,
    source_event_id: "src-old",
    source_head_event_id: "src-head",
    value: row.scan_value,
    value_html: row.scan_value_html,
    validated: 1,
    endorsement_count: 2,
    last_editor: "ada",
    word_count: 4,
    content_hash: "hash",
    last_edit_at: 1,
    lane_tag: row.lane_tag,
    lane_archived_at: null,
  }
}

describe("write gates", () => {
  it("stays a dry run unless the flag, the phrase, and an env switch are all set", () => {
    const phrase = "write to the database"
    const rows = [
      writesEnabled({ writeFlag: false, confirm: phrase, repairWrite: "1", rw: undefined }),
      writesEnabled({ writeFlag: true, confirm: "yes", repairWrite: "1", rw: undefined }),
      writesEnabled({ writeFlag: true, confirm: phrase, repairWrite: undefined, rw: undefined }),
      writesEnabled({ writeFlag: true, confirm: phrase, repairWrite: undefined, rw: "1" }),
      writesEnabled({ writeFlag: true, confirm: phrase, repairWrite: "1", rw: undefined }),
    ]
    expect(rows).toEqual([false, false, false, true, true])
  })

  it("requires the live endpoint to equal the expected one", () => {
    expect(endpointMatches("ep-example", "ep-example")).toBe(true)
    expect(endpointMatches("ep-example", "ep-other")).toBe(false)
    expect(endpointMatches("", "ep-example")).toBe(false)
    expect(endpointMatches("ep-example", "  ")).toBe(false)
  })
})

describe("decideLive", () => {
  it("keeps validation for a convert that still passes, and not for a copy", () => {
    const convert = entry()
    expect(decideLive(convert, head(convert), snap(convert))).toEqual({
      kind: "write",
      keepValidation: true,
      newValue: converted,
    })
    const copy = entry({
      action: "copy",
      keep_validation: true,
      new_value: String.raw`River text \f + \fr 1:1 \ft example note\f* continues.`,
      src_value: String.raw`River text \f + \fr 1:1 \ft example note\f* continues.`,
      scan_value: "River text continues.",
      scan_value_html: null,
    })
    expect(decideLive(copy, head(copy), snap(copy))).toMatchObject({ kind: "write", keepValidation: false })
  })

  it("does not write a repair whose live value fails the checks", () => {
    const tampered = entry({ new_value: converted.replace("river", "ocean") })
    const decision = decideLive(tampered, head(tampered), snap(tampered))
    expect(decision.kind).toBe("review")
    if (decision.kind === "review") {
      expect(decision.category).toBe("repair_check_failed")
      expect(decision.reason).toContain("meaning_unchanged")
      expect(decision.restoreText).toContain(String.raw`\ft example note`)
    }
  })

  it("holds a project with no target lane instead of creating one", () => {
    const row = entry()
    expect(decideLive(row, head(row, { ntarget: 0 }), snap(row))).toMatchObject({
      kind: "held",
      category: "new_lane",
    })
  })

  it("holds an untagged lane when a grant file names the project, and never grants it", () => {
    const untagged = entry({ lane_tag: "", status: "planned" })
    const parts = partitionPlan([untagged, entry({ status: "review" }), entry({ status: "skip" })], {
      [untagged.project_id]: { preview: true },
    })
    expect(parts.heldForGrant).toEqual([untagged])
    expect(parts.wouldWrite).toEqual([])
    expect(parts.review).toHaveLength(1)
    expect(parts.skipped).toHaveLength(1)
  })
})
