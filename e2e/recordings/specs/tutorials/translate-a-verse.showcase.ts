import { expect } from "@playwright/test"
import { Workspace } from "../../../helpers/page-objects/Workspace"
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
    await show.point(row.locator('[data-showcase="editor.source"]').first())
    await show.point(target)
  })

  await t.say("click", async () => {
    await show.click(target, { real: false })
    await ws.activateTargetCell(EMPTY_VERSE)
  })

  // Typed while the line is said, at a pace a person can follow.
  await t.say("type", async () => {
    await page.keyboard.type(TRANSLATION, { delay: 45 })
  })

  await t.say("save", async () => {
    // Leaving the cell saves it: wait for the server to take the write.
    const saved = page.waitForResponse(
      (response) => response.ok() && response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/events"),
      { timeout: 20_000 },
    )
    // Click beside this verse's own source text, not the page object's
    // blurEditor(): that clicks the first row on the page, which scrolls the
    // verse just typed out of view while the line about saving is said.
    const beside = row.getByTestId("source-context-line").first()
    await show.click(beside, { real: false })
    await beside.click({ position: { x: 1, y: 1 } })
    await saved
    await expect(target).toContainText(TRANSLATION)
  })

  await t.say("outro", async () => {
    await ws.expectSelfValidated(EMPTY_VERSE)
    await show.point(ws.validationToggle(EMPTY_VERSE))
  })
})
