import { describe, expect, it } from "vitest"
import { parseCsv } from "./csv"
import { humanReviewCsv, reviewListCsv } from "./review-csv"
import type { PlanEntry } from "./types"
import { HUMAN_REVIEW_COLUMNS } from "./types"

const note = String.raw`\f + \fr 1:1 \ft example note\f*`

function review(over: Partial<PlanEntry> = {}): PlanEntry {
  return {
    project_id: "proj-example",
    file_id: "file-example",
    cell_id: "cell-example",
    lane_id: "lane-example-0001",
    org: "Example Org",
    project: "Example Project",
    ref: "GEN 1:1",
    action: "copy",
    cases: "lost-note",
    lane_tag: "ex",
    scan_event_id: "evt-live",
    scan_value: "River text continues.",
    scan_value_html: null,
    file_name: "GEN.usfm",
    status: "review",
    category: "non_import_note",
    reason: "note was written in Aquilla by ada, not by the Codex import",
    restore_text: note,
    ...over,
  }
}

describe("human review CSV", () => {
  it("ends with footnote text to restore", () => {
    const csv = humanReviewCsv([review(), review({ status: "planned", category: undefined, restore_text: "should not appear" })])
    const parsed = parseCsv(csv)
    expect(csv.split("\n")[0]).toBe(HUMAN_REVIEW_COLUMNS.join(","))
    expect(HUMAN_REVIEW_COLUMNS.at(-1)).toBe("footnote text to restore")
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({
      org: "Example Org",
      "cell link": "https://aquilla.app/project/proj-example/editor/file/file-example?cellId=cell-example&lane=lane-exa&flash=1",
      "flag source": "Held back during automatic repair",
      "restore footnote": "FALSE",
      "footnote text to restore": note,
    })
    expect(parsed[0]?.["reason for review"]).toContain("ada")
  })

  it("keeps the same note on the runner review list", () => {
    const parsed = parseCsv(reviewListCsv([review()], "footnote repair plan"))
    expect(Object.keys(parsed[0] ?? {}).at(-1)).toBe("footnote_to_restore")
    expect(parsed[0]?.footnote_to_restore).toBe(note)
  })
})
