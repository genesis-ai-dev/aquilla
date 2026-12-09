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

  await t.say("find", async (beat) => {
    await show.point(row.locator('[data-showcase="editor.source"]').first())
    await beat.at(0.5)
    await show.point(target)
  })

  // Click to activate while unzoomed, then smoothly zoom in once on verse 6
  // while typing and stay calmly framed through autosave and validation.
  await t.say("click", async (beat) => {
    await show.click(target, { real: false })
    await ws.activateTargetCell(EMPTY_VERSE)
    await show.zoomTo(row, { scale: 1.25, wait: false })
    await beat.at(0.45)
    await page.keyboard.type(TRANSLATION, { delay: 24 })
  })

  await t.say("save", async (beat) => {
    await beat.at(0.15)
    // Click a neutral spot in the source text column (well below the editable
    // verse label header) so autosave triggers cleanly without entering label edit.
    await clickOutsideTarget(row, show)
    await expect(target).toContainText(TRANSLATION, { timeout: 20_000 })
    await expect(row.locator("input")).toHaveCount(0)
  })

  await t.say("outro", async (beat) => {
    await ws.expectSelfValidated(EMPTY_VERSE)
    await beat.at(0.2)
    await show.point(ws.validationToggle(EMPTY_VERSE))
    await beat.at(0.72)
    await show.zoomReset({ wait: false })
  })
})
