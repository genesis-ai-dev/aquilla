import { expect } from "@playwright/test"
import { Workspace } from "../../../helpers/page-objects/Workspace"
import { clickOutsideTarget } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

// John 1:6, Louis Segond 1910 (public domain), as the demo's other verses are.
const TRANSLATION = "Il y eut un homme envoyé de Dieu: son nom était Jean."
/** The demo's sixth verse is the one left without a translation. */
const EMPTY_VERSE = 5

tutorial("translate-a-verse", async (t) => {
  const { page, show } = t
  const ws = new Workspace(page)
  const row = ws.cellRow(EMPTY_VERSE)
  const target = row.locator('[data-cell-type="target"]').first()

  await row.scrollIntoViewIfNeeded()
  await t.say("intro")

  await t.say("find", async () => {
    await show.point(target)
  })

  // Click to activate while unzoomed, then smoothly zoom in once on verse 6
  // while typing and stay calmly framed through autosave and validation.
  await t.say("click", async () => {
    await show.click(target, { real: false })
    await ws.activateTargetCell(EMPTY_VERSE)
    await show.zoomTo(row, { scale: 1.25, wait: false })
    await page.keyboard.type(TRANSLATION, { delay: 28 })
  })

  await t.say("save", async () => {
    // Leaving the cell saves it: wait for the server to take the write.
    const saved = page.waitForResponse(
      (response) => response.ok() && response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/events"),
      { timeout: 20_000 },
    )
    // Click a neutral spot in the source text column (well below the editable
    // verse label header) so autosave triggers cleanly without entering label edit.
    await clickOutsideTarget(row, show)
    await saved
    await expect(target).toContainText(TRANSLATION)
    await expect(row.locator("input")).toHaveCount(0)
  })

  await t.say("outro", async () => {
    await ws.expectSelfValidated(EMPTY_VERSE)
    await show.point(ws.validationToggle(EMPTY_VERSE))
    await show.zoomReset({ wait: false })
  })
})
