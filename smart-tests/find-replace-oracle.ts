import type { ProjectedCellRow } from "../e2e/helpers/seed-project"
import type { Outcome } from "./outcome"

/** A translator replaces every occurrence of `findTerm` with `replaceTerm` across target cells. */
export interface FindReplaceContract {
  findTerm: string
  replaceTerm: string
  matchedCellIds: string[]
  baseline: ProjectedCellRow[]
}

/** Pure expected target string after replacing every literal occurrence of `findTerm`. */
export function expectedReplacedValue(value: string, findTerm: string, replaceTerm: string): string {
  return value.split(findTerm).join(replaceTerm)
}

/**
 * Pure independent oracle for find-and-replace across a file.
 * Verifies every matched target row updated cleanly (and advanced its chain
 * head), every unmatched target row and every source row remained byte-for-byte
 * identical to baseline, and a fresh browser session displays the new text.
 */
export function verifyFindReplace(
  contract: FindReplaceContract,
  rows: ProjectedCellRow[],
  freshVisibleByCell: Record<string, string | null>,
  inputObserved: boolean,
): Outcome {
  const matched = new Set(contract.matchedCellIds)
  const baselineTargets = new Map(
    contract.baseline
      .filter((row) => row.side === "target")
      .map((row) => [row.cellId, row]),
  )
  const currentTargets = new Map(
    rows
      .filter((row) => row.side === "target")
      .map((row) => [row.cellId, row]),
  )

  const matchedUpdated = contract.matchedCellIds.length > 0
    && contract.matchedCellIds.every((cellId) => {
      const before = baselineTargets.get(cellId)
      const after = currentTargets.get(cellId)
      if (!before || !after) return false
      const expected = expectedReplacedValue(before.value, contract.findTerm, contract.replaceTerm)
      return expected !== before.value
        && after.value === expected
        && after.eventId !== before.eventId
    })

  const freshSession = contract.matchedCellIds.length > 0
    && contract.matchedCellIds.every((cellId) => {
      const before = baselineTargets.get(cellId)
      if (!before) return false
      const expected = expectedReplacedValue(before.value, contract.findTerm, contract.replaceTerm)
      return (freshVisibleByCell[cellId] ?? "").trim() === expected
    })

  const protectedRows = (values: ProjectedCellRow[]) => values
    .filter((row) => !(row.side === "target" && matched.has(row.cellId)))
    .map((row) => JSON.stringify([row.cellId, row.side, row.value, row.eventId, row.validated]))
    .sort()

  const unmatchedUntouched = JSON.stringify(protectedRows(contract.baseline))
    === JSON.stringify(protectedRows(rows))

  const checks = {
    matchedUpdated,
    unmatchedUntouched,
    freshSession,
    inputObserved,
  }
  const passed = Object.values(checks).every(Boolean)
  return {
    verdict: passed ? "passed" : inputObserved ? "product_failure" : "inconclusive",
    checks,
    reason: passed
      ? "Every matched translation updated durably and every unmatched cell stayed unchanged."
      : inputObserved
        ? "Find & replace accepted input, but the durable outcome contract failed."
        : "The agent did not establish the find-and-replace input; this is not a verified product failure.",
  }
}
