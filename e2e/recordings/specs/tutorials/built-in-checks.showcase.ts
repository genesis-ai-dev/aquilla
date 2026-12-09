import { expect } from "@playwright/test"
import { Workspace } from "../../../helpers/page-objects/Workspace"
import { clickOutsideTarget } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

/** John 1:2. Its source ends with a period, and so does its translation. */
const VERSE = 1
const WITHOUT_PERIOD = "Elle était au commencement avec Dieu"

tutorial("built-in-checks", async (t) => {
  const { page, show } = t
  const ws = new Workspace(page)
  const row = ws.cellRow(VERSE)
  const target = row.locator('[data-cell-type="target"]').first()
  const flag = row.getByRole("img", { name: /^Line 2\. End punctuation/ })

  await t.say("intro")

  await t.say("flag", async () => {
    // Take the period off the end, as a translator might by accident.
    await show.click(target, { real: false })
    await ws.activateTargetCell(VERSE)
    await page.keyboard.press("End")
    await page.keyboard.press("Backspace")
    await clickOutsideTarget(row)
    await expect(target).toContainText(WITHOUT_PERIOD)
    await expect(flag).toBeVisible({ timeout: 10_000 })
    await t.closeUp(flag, async () => {
      await show.point(flag)
    }, 1.35)
  })

  await t.say("open", async () => {
    await t.closeUp(flag, async () => {
      await show.click(flag)
      await expect(page.getByText(/End punctuation/).first()).toBeVisible({ timeout: 8_000 })
    }, 1.35)
  })

  await t.say("file", async () => {
    await page.keyboard.press("Escape")
    const fileOptions = page.getByRole("button", { name: /^File options$/ })
    await show.click(fileOptions)
    const checkFile = page.getByRole("menuitemcheckbox", { name: /^Check file/ })
    await expect(checkFile).toBeVisible()
    await show.click(checkFile, { ms: 380 })
    await page.keyboard.press("Escape")
    await expect(page.getByText("File check", { exact: true })).toBeVisible()
    await show.point(page.getByText("End punctuation", { exact: true }).last())
  })

  await t.say("outro", async () => {
    // Put the period back visibly so the flag clears and the file check updates.
    await show.click(target, { real: false })
    await ws.activateTargetCell(VERSE)
    await page.keyboard.press("End")
    await page.keyboard.type(".")
    await clickOutsideTarget(row)
    await expect(flag).toBeHidden({ timeout: 10_000 })
    // Close the File check drawer (never matching the file tab's "Close John 1").
    const closeDrawer = page.getByRole("button", { name: /^(Close|Close file check|Close panel)$/i }).filter({ visible: true }).first()
    if (await closeDrawer.isVisible().catch(() => false)) {
      await closeDrawer.click()
    }
    await show.point(target)
  })
})
