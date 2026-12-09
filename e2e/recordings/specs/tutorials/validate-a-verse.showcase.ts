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

  await t.say("read", async () => {
    await show.point(row.locator('[data-showcase="editor.source"]').first())
    await show.point(row.locator('[data-showcase="editor.target"]').first())
  })

  await t.say("ring", async () => {
    await t.closeUp(ring, async () => {
      // Visual click ring, click SFX, and validation trigger simultaneously.
      await show.click(ring, { real: false })
      await ws.validateCell(VERSE)
      await expect(ring).toHaveAttribute("aria-pressed", "true", { timeout: 10_000 })
    }, 1.35)
  })

  await t.say("done", async () => {
    await t.closeUp(ring, async () => {
      await show.point(ring)
    }, 1.35)
  })

  await t.say("count", async () => {
    await expect(unvalidated).toContainText(/4\W* unvalidated/, { timeout: 10_000 })
    await t.closeUp(unvalidated, async () => {
      await show.point(unvalidated)
    }, 1.35)
  })

  // The take ends with the list open: the check's own list of who validated,
  // with the bin that removes yours. Nothing is removed.
  await t.say("outro", async () => {
    await show.click(ring)
    await expect(page.getByText("Text validated by")).toBeVisible({ timeout: 8_000 })
    await expect(page.getByRole("button", { name: "Remove your validation", exact: true })).toBeVisible()
  })
})
