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

  // Zoom in once on the flagged line number and stay zoomed in through `open`.
  await t.say("flag", async () => {
    await show.click(target, { real: false })
    await ws.activateTargetCell(VERSE)
    await page.keyboard.press("End")
    await page.keyboard.press("Backspace")
    await clickOutsideTarget(row)
    await expect(target).toContainText(WITHOUT_PERIOD)
    await expect(flag).toBeVisible({ timeout: 10_000 })
    await show.zoomTo(flag, { scale: 1.3 })
    await show.point(flag)
  })

  await t.say("open", async () => {
    await show.click(flag, { menu: true, real: false })
    await flag.evaluate((el: HTMLElement) => el.click())
    await expect(page.getByText(/End punctuation/).first()).toBeVisible({ timeout: 8_000 })
  })

  // Ease smoothly back out to show the top-right three-dot menu and File check.
  await t.say("file", async (beat) => {
    await page.keyboard.press("Escape")
    await show.zoomReset()
    await beat.at(0.32)
    const fileOptions = page.getByRole("button", { name: /^File options$/ })
    await show.click(fileOptions)
    const checkFile = page.getByRole("menuitemcheckbox", { name: /^Check file/ })
    await expect(checkFile).toBeVisible()
    await beat.at(0.68)
    await show.click(checkFile, { menu: true })
    await page.keyboard.press("Escape")
    await expect(page.getByText("File check", { exact: true })).toBeVisible()
    await show.point(page.getByText("End punctuation", { exact: true }).last())
  })

  await t.say("outro", async () => {
    await show.click(target, { real: false })
    await ws.activateTargetCell(VERSE)
    await page.keyboard.press("End")
    await page.keyboard.type(".")
    await clickOutsideTarget(row)
    await expect(flag).toBeHidden({ timeout: 10_000 })
    // Close the File check drawer (never matching the file tab's "Close John 1").
    const closeDrawer = page.getByRole("button", { name: /^(Close|Close file check|Close panel)$/i }).filter({ visible: true }).first()
    if (await closeDrawer.isVisible().catch(() => false)) {
      await show.click(closeDrawer, { ms: 460, hoverMs: 140, settleMs: 140 })
    }
    await show.point(target)
  })
})
