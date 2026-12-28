import { expect } from "@playwright/test"
import { Workspace } from "../../../helpers/page-objects/Workspace"
import { tutorial } from "../../tutorials/tutorial"

const VERSE = 1
const COMMENT = "Should this be « Elle » or « Il »? Let's agree before we go on."

tutorial("comment-on-a-verse", async (t) => {
  const { page, show } = t
  const ws = new Workspace(page)
  const row = ws.cellRow(VERSE)
  const drawer = page.locator("[data-testid='comments-drawer']").first()

  await t.say("intro")

  await t.say("open", async (beat) => {
    // Hover over the verse row so its action rail reveals visibly on camera.
    await show.point(row.locator('[data-showcase="editor.target"]').first(), { hover: true })
    const rail = row.locator('[data-slot="cell-action-rail"]')
    await expect(rail).toHaveAttribute("data-revealed", "true", { timeout: 5_000 })
    const overflow = rail.locator('[data-slot="cell-action-rail-overflow"]')
    await expect(overflow).toBeVisible({ timeout: 5_000 })

    // Glide to More actions (•••) right as narration says "click More actions".
    await beat.at(0.28)
    await show.click(overflow, { menu: true, real: false })
    await overflow.click({ force: true })

    // Let the nested icon menu show (rendered in a Radix portal on body), then
    // glide to Add comment as narration says it.
    const addComment = page.locator('button[aria-label="Add comment"]').first()
    await expect(addComment).toBeVisible({ timeout: 5_000 })
    await beat.at(0.62)
    await show.click(addComment, { menu: true })
    await expect(drawer).toBeVisible()
  })

  const composer = drawer.getByRole("textbox", { name: "New thread" })
  await t.say("write", async () => {
    await show.click(composer, { ms: 560, hoverMs: 140, settleMs: 120 })
    await composer.pressSequentially(COMMENT, { delay: 16 })
  })

  const post = drawer.getByRole("button", { name: "Post" })
  await t.say("post", async (beat) => {
    await show.click(post, { menu: true })
    const item = drawer.getByRole("listitem").first()
    await expect(item).toContainText(COMMENT, { timeout: 10_000 })
    await beat.at(0.55)
    await show.point(item)
  })

  await t.say("outro")
})
