import { describe, expect, it } from "vitest"
import type { PortfolioProject } from "@/lib/frontier/portfolio"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"
import { buildLaneOptions, egressInventoryOf, egressSelections } from "./useOrgEgressData"

const project = (id: string) => ({
  id, name: id, files: [{ id: `${id}-f`, name: "a", type: "usfm", cellCount: 1 }],
}) as unknown as CloudProjectSummary
const portfolio = (id: string, lanes: { lane: string; name: string; role: string }[]) => ({
  id, name: id, totalCells: 1, filledCells: 0, validatedCells: 0, lastEditAt: null, lanes,
}) as unknown as PortfolioProject

const projects = [project("bible"), project("film")]
const byId = new Map([
  ["bible", portfolio("bible", [{ lane: "Spanish", name: "Spanish", role: "target" }, { lane: "", name: "English", role: "source" }])],
  ["film", portfolio("film", [{ lane: "6a77", name: "Arabic", role: "target" }, { lane: "", name: "English", role: "source" }])],
])

describe("Data egress languages", () => {
  it("offers the languages the projects have, by tag, and no '' that none of them has", () => {
    expect(buildLaneOptions(projects, byId)).toEqual([
      { lane: "6a77", label: "Arabic" },
      { lane: "Spanish", label: "Spanish" },
    ])
  })

  it("still offers '' for a project the portfolio does not cover", () => {
    expect(buildLaneOptions(projects, new Map())).toEqual([{ lane: "", label: "Default" }])
  })

  it("tells the export which languages each project has", () => {
    const { rows, projectMeta } = egressInventoryOf(projects, byId)
    const picked = egressSelections(rows, new Set(rows.map((r) => r.fileId)), projectMeta)
    expect(picked.map((s) => s.lanes)).toEqual([["Spanish"], ["6a77"]])
  })
})
