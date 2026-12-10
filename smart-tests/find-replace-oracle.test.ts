import { describe, expect, it } from "vitest"
import {
  expectedReplacedValue,
  verifyFindReplace,
  type FindReplaceContract,
} from "./find-replace-oracle"
import type { ProjectedCellRow } from "../e2e/helpers/seed-project"

const source = (cellId: string, value: string): ProjectedCellRow => ({
  cellId, side: "source", value, eventId: `s-${cellId}`,
  validated: false, aiDrafted: false,
})
const target = (cellId: string, value: string, eventId = `t-${cellId}`): ProjectedCellRow => ({
  cellId, side: "target", value, eventId,
  validated: false, aiDrafted: false,
})

const baseline: ProjectedCellRow[] = [
  source("v1", "The Lord is my shepherd."),
  target("v1", "Bwana ni mchungaji wangu."),
  source("v2", "He leads me beside still waters."),
  target("v2", "Kando ya maji ya utulivu huniongoza."),
  source("v6", "I shall dwell in the house of the Lord forever."),
  target("v6", "Nami nitakaa nyumbani mwa Bwana milele."),
]

const contract: FindReplaceContract = {
  findTerm: "Bwana",
  replaceTerm: "Mwenyezi",
  matchedCellIds: ["v1", "v6"],
  baseline,
}

const replacedRows: ProjectedCellRow[] = [
  source("v1", "The Lord is my shepherd."),
  target("v1", "Mwenyezi ni mchungaji wangu.", "t-v1-2"),
  source("v2", "He leads me beside still waters."),
  target("v2", "Kando ya maji ya utulivu huniongoza."),
  source("v6", "I shall dwell in the house of the Lord forever."),
  target("v6", "Nami nitakaa nyumbani mwa Mwenyezi milele.", "t-v6-2"),
]

const freshVisible = {
  v1: "Mwenyezi ni mchungaji wangu.",
  v6: "Nami nitakaa nyumbani mwa Mwenyezi milele.",
}

describe("verifyFindReplace", () => {
  it("accepts a clean replace across all matched cells leaving unmatched rows untouched", () => {
    expect(expectedReplacedValue("Bwana ni Bwana", "Bwana", "Mwenyezi")).toBe("Mwenyezi ni Mwenyezi")
    const outcome = verifyFindReplace(contract, replacedRows, freshVisible, true)
    expect(outcome.verdict).toBe("passed")
    expect(outcome.checks).toEqual({
      matchedUpdated: true,
      unmatchedUntouched: true,
      freshSession: true,
      inputObserved: true,
    })
  })

  it("rejects a partial replace where only one of two matched cells updated", () => {
    const partial = replacedRows.map((row) =>
      row.cellId === "v6" && row.side === "target" ? baseline[5] : row)
    const outcome = verifyFindReplace(contract, partial, freshVisible, true)
    expect(outcome.verdict).toBe("product_failure")
    expect(outcome.checks.matchedUpdated).toBe(false)
  })

  it("rejects an accidental edit to an unmatched cell", () => {
    const mutatedUnmatched = replacedRows.map((row) =>
      row.cellId === "v2" && row.side === "target"
        ? { ...row, value: "Corrupted verse 2", eventId: "t-v2-bad" } : row)
    const outcome = verifyFindReplace(contract, mutatedUnmatched, freshVisible, true)
    expect(outcome.verdict).toBe("product_failure")
    expect(outcome.checks.unmatchedUntouched).toBe(false)
  })

  it("rejects stale fresh-session text", () => {
    const outcome = verifyFindReplace(contract, replacedRows, { ...freshVisible, v6: "Bwana" }, true)
    expect(outcome.verdict).toBe("product_failure")
    expect(outcome.checks.freshSession).toBe(false)
  })

  it("returns inconclusive when input was never observed", () => {
    const outcome = verifyFindReplace(contract, baseline, { v1: "", v6: "" }, false)
    expect(outcome.verdict).toBe("inconclusive")
  })
})
