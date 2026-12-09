import { expect } from "@playwright/test"
import { Workspace } from "../../../helpers/page-objects/Workspace"
import { tutorial } from "../../tutorials/tutorial"

/** John 1:2: translated in the demo, validated by nobody yet. */
const VERSE = 1

tutorial("validate-a-verse", async (t) => {
  const { page, show } = t
  const ws = new Workspace(page)
  const row = ws.cellRow(VERSE)
  const ring = ws.validationToggle(VERSE)
  // The app wraps its numbers in bidi isolates: match round them.
  const unvalidated = page.getByText(/unvalidated$/).first()

  await expect(unvalidated).toContainText(/5\W* unvalidated/)
  await t.say("intro")

  await t.say("read", async (beat) => {
    await show.point(row.locator('[data-showcase="editor.source"]').first())
    await beat.at(0.5)
    await show.point(row.locator('[data-showcase="editor.target"]').first())
  })

  // Zoom in once on the validation circle and stay rock-steady through `done`.
  // Dispatch the click directly on the button DOM node (instead of row.hover +
  // focus + Space) so Chromium never snaps horizontal scroll while zoomed.
  await t.say("ring", async (beat) => {
    await show.zoomTo(ring, { scale: 1.3 })
    await beat.at(0.45)
    await show.click(ring, { real: false })
    await ring.evaluate((el: HTMLElement) => el.click())
    await expect(ring).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 })
  })

  await t.say("done", async () => {
    await show.point(ring)
  })

  // Ease smoothly back out to show the full editor & status bar at the bottom.
  await t.say("count", async (beat) => {
    await show.zoomReset()
    await expect(unvalidated).toContainText(/4\W* unvalidated/, { timeout: 10_000 })
    await beat.at(0.32)
    await show.point(unvalidated)
  })

  // The take ends with the list open: the check's own list of who validated,
  // with the bin that removes yours. Nothing is removed.
  await t.say("outro", async (beat) => {
    await beat.at(0.2)
    await show.click(ring)
    await expect(page.getByText("Text validated by")).toBeVisible({ timeout: 8_000 })
    const remove = page.getByRole("button", { name: "Remove your validation", exact: true })
    await expect(remove).toBeVisible()
    await beat.at(0.65)
    await show.point(remove, { hover: true })
  })
})
