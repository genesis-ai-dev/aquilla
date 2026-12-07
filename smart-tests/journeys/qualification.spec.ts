import { test, expect } from "@playwright/test"
import { readProjectedCells, readSeededFileEvents } from "../../e2e/helpers/seed-project"
import { Workspace } from "../../e2e/helpers/page-objects/Workspace"
import {
  prepareEdit, prepareValidation, prepareRetractValidation, prepareFindReplace,
  authenticatedPage, editorUrl, verifyInFreshSession, validationButton,
} from "../fixture"
import { verifyEdit } from "../outcome"
import {
  expectedReplacedValue, verifyFindReplace,
} from "../find-replace-oracle"
import {
  retractionLanded, retractionLogClean, translationsUntouched,
  validationLanded, validationLogClean,
} from "../validation-oracle"

/** Poll an authoritative read until it satisfies the contract, or expire.
 * Expiry records the failed contract; it never retries the gesture. */
async function pollFor<T>(read: () => Promise<T>, satisfied: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 10_000
  let value = await read()
  while (!satisfied(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    value = await read()
  }
  return value
}

test("oracle qualification: rejects a missing write and accepts a real durable edit", async ({ browser }, testInfo) => {
  const fixture = await prepareEdit()
  const { session, seeded, contract } = fixture
  const { page, context } = await authenticatedPage(browser, session, seeded)
  try {
    await page.goto(editorUrl(seeded))
    const workspace = new Workspace(page)
    await workspace.waitForEditor(contract.cellId)
    // Known broken outcome: visible optimistic text alone must never pass.
    const missingWrite = verifyEdit(contract,
      await readProjectedCells(session.jwt, seeded), contract.expected, true)
    expect(missingWrite.verdict).toBe("product_failure")
    expect(missingWrite.checks.durableTarget).toBe(false)

    await workspace.editCell(0, contract.expected)
    const realEdit = await verifyInFreshSession(browser, fixture, true)
    expect(realEdit.verdict).toBe("passed")
    // Reverse the durable outcome to model a lost/incorrect projection.
    const wrongProjection = verifyEdit(contract,
      realEdit.rows.map((row) => row.side === "target" ? { ...row, value: "lost edit" } : row),
      realEdit.freshVisible, true)
    expect(wrongProjection.verdict).toBe("product_failure")
    await testInfo.attach("oracle-qualification", {
      body: JSON.stringify({ missingWrite, realEdit, wrongProjection }, null, 2),
      contentType: "application/json",
    })
  } finally {
    await context.close()
  }
})

test("oracle qualification: rejects an unsigned and a misplaced validation, accepts a real sign-off", async ({ browser }, testInfo) => {
  const fixture = await prepareValidation()
  const { session, seeded, contract } = fixture
  const { page, context } = await authenticatedPage(browser, session, seeded)
  try {
    await page.goto(editorUrl(seeded))
    const button = validationButton(page, contract.cellId)
    await expect(button).toBeVisible({ timeout: 30_000 })
    // Known broken outcome: a translated but unsigned file must never pass.
    expect(validationLanded(contract, contract.baseline)).toBe(false)
    expect(validationLogClean(contract,
      await readSeededFileEvents(session.jwt, seeded.projectId, seeded.fileId))).toBe(false)

    await button.click()
    await expect(button).toHaveAttribute("aria-pressed", "true")
    const rows = await pollFor(() => readProjectedCells(session.jwt, seeded),
      (value) => validationLanded(contract, value))
    const events = await readSeededFileEvents(session.jwt, seeded.projectId, seeded.fileId)
    const real = {
      durableValidation: validationLanded(contract, rows),
      signOffLogClean: validationLogClean(contract, events),
      translationsUntouched: translationsUntouched(contract, rows),
    }
    expect(real).toEqual({
      durableValidation: true, signOffLogClean: true, translationsUntouched: true,
    })
    // Move the sign-off to a neighbour to model a wrong-cell projection.
    const misplaced = rows.map((row) => row.side === "target"
      ? { ...row, validated: row.cellId !== contract.cellId } : row)
    expect(validationLanded(contract, misplaced)).toBe(false)
    expect(translationsUntouched(contract, misplaced)).toBe(false)
    await testInfo.attach("oracle-qualification", {
      body: JSON.stringify({ real, rows, misplaced,
        events: events.map(({ id, kind, author }) => ({ id, kind, author })) }, null, 2),
      contentType: "application/json",
    })
  } finally {
    await context.close()
  }
})

test("oracle qualification: rejects an unretracted validation and accepts a real sign-off retraction", async ({ browser }, testInfo) => {
  const fixture = await prepareRetractValidation()
  const { session, seeded, contract } = fixture
  const { page, context } = await authenticatedPage(browser, session, seeded)
  try {
    await page.goto(editorUrl(seeded))
    const button = validationButton(page, contract.cellId)
    await expect(button).toBeVisible({ timeout: 30_000 })
    await expect(button).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 })
    // Known broken outcome: a still-validated row must never pass retraction.
    expect(retractionLanded(contract, contract.baseline)).toBe(false)
    expect(retractionLogClean(contract,
      await readSeededFileEvents(session.jwt, seeded.projectId, seeded.fileId))).toBe(false)

    await button.click()
    const remove = page.getByRole("button", { name: "Remove your validation", exact: true })
    await expect(remove).toBeVisible({ timeout: 10_000 })
    await remove.click()
    await expect(button).toHaveAttribute("aria-pressed", "false", { timeout: 15_000 })

    const rows = await pollFor(() => readProjectedCells(session.jwt, seeded),
      (value) => retractionLanded(contract, value))
    const events = await readSeededFileEvents(session.jwt, seeded.projectId, seeded.fileId)
    const real = {
      durableRetraction: retractionLanded(contract, rows),
      retractionLogClean: retractionLogClean(contract, events),
      translationsUntouched: translationsUntouched(contract, rows),
    }
    expect(real).toEqual({
      durableRetraction: true, retractionLogClean: true, translationsUntouched: true,
    })
    await testInfo.attach("oracle-qualification", {
      body: JSON.stringify({ real, rows,
        events: events.map(({ id, cellId, kind, author }) => ({ id, cellId, kind, author })) }, null, 2),
      contentType: "application/json",
    })
  } finally {
    await context.close()
  }
})

test("oracle qualification: rejects unreplaced or partial find-and-replace and accepts a full replace", async ({ browser }, testInfo) => {
  const fixture = await prepareFindReplace()
  const { session, seeded, contract } = fixture
  const { page, context } = await authenticatedPage(browser, session, seeded)
  try {
    const expectedByCell = Object.fromEntries(
      contract.matchedCellIds.map((cellId) => {
        const before = contract.baseline.find((row) => row.side === "target" && row.cellId === cellId)
        return [cellId, expectedReplacedValue(before?.value ?? "", contract.findTerm, contract.replaceTerm)]
      }),
    )
    // Known broken outcome: unreplaced baseline must fail even if UI claims success.
    const unreplaced = verifyFindReplace(contract, contract.baseline, expectedByCell, true)
    expect(unreplaced.verdict).toBe("product_failure")
    expect(unreplaced.checks.matchedUpdated).toBe(false)

    await page.goto(editorUrl(seeded))
    await expect(page.locator("aside").getByRole("button", { name: "Search", exact: true })).toBeVisible({ timeout: 30_000 })
    await page.locator("aside").getByRole("button", { name: "Search", exact: true }).click()
    await page.getByRole("button", { name: "Find & replace" }).click()
    await page.getByRole("button", { name: /open find & replace/i }).click()

    const dialog = page.getByRole("dialog")
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    await dialog.getByRole("combobox").first().fill(contract.findTerm)
    await dialog.getByRole("textbox", { name: /^Replacement text$/ }).fill(contract.replaceTerm)
    const apply = dialog.locator("button[aria-busy]").first()
    await expect(apply).toBeEnabled({ timeout: 15_000 })
    await apply.click()

    const rows = await pollFor(() => readProjectedCells(session.jwt, seeded), (current) =>
      contract.matchedCellIds.every((cellId) =>
        current.some((row) => row.side === "target" && row.cellId === cellId
          && row.value === expectedByCell[cellId])))
    const real = verifyFindReplace(contract, rows, expectedByCell, true)
    expect(real.verdict).toBe("passed")
    await testInfo.attach("oracle-qualification", {
      body: JSON.stringify({ unreplaced, real }, null, 2),
      contentType: "application/json",
    })
  } finally {
    await context.close()
  }
})
