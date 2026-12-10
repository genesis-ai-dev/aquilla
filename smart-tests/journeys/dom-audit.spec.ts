import { test, expect } from "@playwright/test"
import { readProjectLanes } from "../../e2e/helpers/frontier-api"
import {
  prepareEdit, prepareValidation, prepareRetractValidation, authenticatedPage,
  editorUrl, targetSurface, validationButton,
  PRACTICE_FIRST_REF, PRACTICE_FIRST_SOURCE, PRACTICE_LAST_REF,
} from "../fixture"
import { observeDom } from "../dom"

test("DOM audit: project surfaces and editor activation use Jev's actual snapshot", async ({ browser }, testInfo) => {
  const fixture = await prepareEdit()
  const { seeded, session, contract } = fixture
  const lanes = await readProjectLanes(session.jwt, seeded.projectId)
  const targetLanes = lanes.filter((lane) => lane.role === "target" && !lane.archivedAt)
  expect(targetLanes.length).toBeGreaterThanOrEqual(2)

  const { page, context } = await authenticatedPage(browser, session, seeded)
  const reports: Awaited<ReturnType<typeof observeDom>>[] = []
  try {
    for (const route of [
      "/app", `/projects/${seeded.projectId}`,
      editorUrl(seeded), `/project/${seeded.projectId}/settings`,
      `/project/${seeded.projectId}/comments`,
      `/project/${seeded.projectId}/memory`,
      `/project/${seeded.projectId}/memory/instructions`,
      `/project/${seeded.projectId}/memory/quality`,
    ]) {
      await page.goto(route)
      // AQU-1354: name the route in every assertion. Eight surfaces share this
      // loop, so a bare failure said only that one of them broke and the row
      // went unexplained for weeks.
      await expect(page.getByText(seeded.projectName, { exact: true }).first(),
        `project name missing on ${route}`).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('[data-testid="cell-area-loading"]'),
        `cell area still loading on ${route}`).toHaveCount(0)
      await expect(page.getByText("Something went wrong", { exact: true }),
        `error boundary rendered on ${route}`).toHaveCount(0)
      reports.push(await observeDom(page))
    }
    await page.goto(editorUrl(seeded))
    const surface = targetSurface(page, contract.cellId)
    const activation = surface.getByRole("button")
    await expect(activation).toBeVisible({ timeout: 30_000 })
    const label = await activation.getAttribute("aria-label")
    expect(label).toContain(`Translation for ${PRACTICE_FIRST_REF}: ${PRACTICE_FIRST_SOURCE}`)
    const before = await observeDom(page)
    // These entry points must exist before hover/focus.
    expect(before.actions.some((action) => action.kind === "click" && action.label === "Search")).toBe(true)
    expect(before.actions.some((action) => action.kind === "click"
      && action.label === `More actions · ${label}`)).toBe(true)
    expect(before.actions.some((action) => action.kind === "click" && action.label === label)).toBe(true)
    expect(before.actions.some((action) => action.kind === "fill" && action.label === label)).toBe(false)
    await activation.press("Space")
    await expect(surface.locator('[contenteditable="true"]')).toBeFocused({ timeout: 30_000 })
    const after = await observeDom(page)
    expect(after.actions.some((action) => action.kind === "fill" && action.label === label)).toBe(true)
    reports.push(before, after)
  } finally {
    await testInfo.attach("dom-audit", {
      body: JSON.stringify({
        scope: "Initial viewport on eight seeded project surfaces, Search dock entry, and editor activation.",
        targetLanes: targetLanes.map((l) => l.language),
        reports,
      }, null, 2),
      contentType: "application/json",
    })
    await context.close()
  }
})

test("DOM audit: the validation control is a named entry point on a translated row", async ({ browser }, testInfo) => {
  const fixture = await prepareValidation()
  const { seeded, session, contract } = fixture
  const { page, context } = await authenticatedPage(browser, session, seeded)
  try {
    await page.goto(editorUrl(seeded))
    const control = validationButton(page, contract.cellId)
    await expect(control).toBeVisible({ timeout: 30_000 })
    const label = await control.getAttribute("aria-label")
    // The sign-off journey cannot start unless this control reaches Jev's
    // snapshot without hover, and its name says which verse it approves.
    expect(label).toContain("Not validated")
    expect(label).toContain(PRACTICE_LAST_REF)
    const report = await observeDom(page)
    expect(report.actions.some((action) => action.kind === "click" && action.label === label)).toBe(true)
    // A per-row name is what stops an agent approving whichever verse is first.
    expect(report.actions.filter((action) => action.kind === "click"
      && action.label?.startsWith("Not validated")).length).toBe(seeded.cellIds.length)
    await testInfo.attach("dom-audit", {
      body: JSON.stringify({
        scope: "The editor's validation gutter on a fully translated Psalm 134 file.",
        label, reports: [report],
      }, null, 2),
      contentType: "application/json",
    })
  } finally {
    await context.close()
  }
})

test("DOM audit: a validated row exposes its withdraw popover to Jev's snapshot", async ({ browser }, testInfo) => {
  const fixture = await prepareRetractValidation()
  const { seeded, session, contract } = fixture
  const { page, context } = await authenticatedPage(browser, session, seeded)
  try {
    await page.goto(editorUrl(seeded))
    const control = validationButton(page, contract.cellId)
    await expect(control).toBeVisible({ timeout: 30_000 })
    await expect(control).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 })
    const label = await control.getAttribute("aria-label")
    expect(label).toContain("Validated by you")
    expect(label).toContain(PRACTICE_LAST_REF)
    const before = await observeDom(page)
    expect(before.actions.some((action) => action.kind === "click" && action.label === label)).toBe(true)
    await control.click()
    await expect(page.getByRole("button", { name: "Remove your validation", exact: true })).toBeVisible({ timeout: 10_000 })
    // Poll across the popover's brief opacity transition so observeDom sees the settled control.
    let after = await observeDom(page)
    await expect.poll(async () => {
      after = await observeDom(page)
      return after.actions.some((action) => action.kind === "click" && action.label === "Remove your validation")
    }, { timeout: 5_000 }).toBe(true)
    await testInfo.attach("dom-audit", {
      body: JSON.stringify({
        scope: "The validated-row check and its Remove your validation popover action.",
        label, reports: [before, after],
      }, null, 2),
      contentType: "application/json",
    })
  } finally {
    await context.close()
  }
})
