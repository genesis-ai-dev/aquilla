import { test, expect } from "@playwright/test"
import { buildIdentity } from "../build"
import {
  prepareFindReplace, authenticatedPage, editorUrl, targetSurface,
} from "../fixture"
import { runJev, JEV_REVISION, type AgentRun } from "../driver"
import { readProjectedCells } from "../../e2e/helpers/seed-project"
import {
  expectedReplacedValue, verifyFindReplace,
} from "../find-replace-oracle"
import type { Outcome } from "../outcome"
import { observeDom } from "../dom"

// A translator uses Search -> Find & replace to replace a repeated term across
// Psalm 134 translations without touching unmatched verses or source text.
test("Jev find and replace: replace-all", async ({ browser }, testInfo) => {
  const fixture = await prepareFindReplace()
  const { seeded, session, contract } = fixture
  const { page, context } = await authenticatedPage(browser, session, seeded)
  const goal = `In project "${seeded.projectName}", file "${seeded.fileName}", `
    + `open Search, switch to Find & replace, open the full Find & Replace panel, `
    + `find "${contract.findTerm}", enter "${contract.replaceTerm}" into Replacement text, `
    + `and click the "Replace 2 cells" button to apply the replacement across matching translations. `
    + `Do not stop until you have clicked the Replace button. Do not edit cells manually.`
  let replacementTyped = false
  let inputObserved = false
  let agent: AgentRun | null = null
  let outcome: Outcome = { verdict: "inconclusive", checks: {}, reason: "Verification did not complete." }
  let pageErrors = 0
  let initialDom: Awaited<ReturnType<typeof observeDom>> | null = null
  let rows: Awaited<ReturnType<typeof readProjectedCells>> = []
  const freshVisibleByCell: Record<string, string | null> = {}
  page.on("pageerror", () => { pageErrors++ })
  const { build, dirty, trackedDiffHash, harnessBuild } = buildIdentity()
  try {
    await page.goto(editorUrl(seeded))
    await expect(targetSurface(page, contract.matchedCellIds[0])).toBeVisible({ timeout: 30_000 })
    initialDom = await observeDom(page)
    agent = await runJev(page, goal, {
      onEvidence: (value) => { agent = value },
      onAction: async (action) => {
        if (action.kind === "fill") {
          replacementTyped ||= await page.locator("input, textarea").evaluateAll(
            (elements, value) => elements.some((element) =>
              ((element as HTMLInputElement).value ?? "").trim() === value),
            contract.replaceTerm,
          )
          return false
        }
        // Only mark inputObserved once the agent actually clicks the Replace apply button
        // after typing the replacement text — otherwise an agent stopping early would read
        // as a false product_failure instead of inconclusive.
        if (replacementTyped && action.kind === "click" && /^Replace\s+(\d+|all)/i.test(action.label)) {
          inputObserved = true
          return true
        }
        return false
      },
    })

    const expectedByCell = new Map(
      contract.matchedCellIds.map((cellId) => {
        const before = contract.baseline.find((row) => row.side === "target" && row.cellId === cellId)
        return [cellId, expectedReplacedValue(before?.value ?? "", contract.findTerm, contract.replaceTerm)]
      }),
    )

    const deadline = Date.now() + 12_000
    rows = await readProjectedCells(session.jwt, seeded)
    const allUpdated = () => contract.matchedCellIds.every((cellId) =>
      rows.some((row) => row.side === "target" && row.cellId === cellId
        && row.value === expectedByCell.get(cellId)))
    while (inputObserved && !allUpdated() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      rows = await readProjectedCells(session.jwt, seeded)
    }

    const fresh = await authenticatedPage(browser, session, seeded)
    try {
      await fresh.page.goto(editorUrl(seeded))
      for (const cellId of contract.matchedCellIds) {
        const surface = targetSurface(fresh.page, cellId)
        await expect(surface).toBeVisible({ timeout: 30_000 })
        const text = await surface.locator("[data-target-read-view] > [data-ph-mask], .ProseMirror").first().innerText()
        freshVisibleByCell[cellId] = text.trim()
      }
    } finally { await fresh.context.close() }

    outcome = verifyFindReplace(contract, rows, freshVisibleByCell, inputObserved)
    if (pageErrors > 0 && outcome.verdict === "passed") {
      outcome = {
        ...outcome,
        verdict: "product_failure",
        checks: { ...outcome.checks, noPageErrors: false },
        reason: "The browser raised an uncaught application error.",
      }
    }
    if (["driver_error", "timed_out", "budget_exhausted"].includes(agent.status)
      && outcome.verdict === "passed") {
      outcome = { ...outcome, verdict: "inconclusive", reason: `Driver stopped: ${agent.status}` }
    }
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ verdict: "passed" })
  } finally {
    await testInfo.attach("smart-testing-evidence", { contentType: "application/json", body: Buffer.from(JSON.stringify({
      schemaVersion: 1, journey: "find-and-replace", condition: "replace-all",
      build, dirty, trackedDiffHash, harnessBuild, jevRevision: JEV_REVISION,
      runId: fixture.runId, projectId: seeded.projectId, fileId: seeded.fileId,
      goal, contract, inputObserved, agent, outcome, rows, freshVisibleByCell, pageErrors, initialDom,
    })) })
    await context.close()
  }
})
