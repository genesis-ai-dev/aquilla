import { expect } from "@playwright/test"
import { tutorial } from "../../tutorials/tutorial"

tutorial("find-your-way-around", async (t) => {
  const { page, show } = t
  const source = page.locator('[data-showcase="editor.source"]').first()
  // The demo's second file, which only a tutorial run seeds (marketing-seed.ts).
  const john = page.locator('[data-showcase="sidebar.file"]').filter({ hasText: "John 1" }).first()
  const mark = page.locator('[data-showcase="sidebar.file"]').filter({ hasText: "Mark" }).first()
  const chapterPicker = page.getByRole("combobox", { name: /Current chapter/ })
  // The app wraps its numbers in bidi isolates, so "6 cells" is not /\d+ cells/.
  const progress = page.getByText(/cells ·.*translated/).first()

  await t.say("intro")

  await t.say("files", async (beat) => {
    await show.point(john)
    await beat.at(0.45)
    await show.click(mark)
    await expect(source).toContainText("The beginning of the gospel")
  })

  await t.say("columns", async (beat) => {
    await beat.at(0.1)
    await show.point("@editor.source")
    await beat.at(0.55)
    await show.point("@editor.target")
  })

  await t.say("chapter", async (beat) => {
    await beat.at(0.22)
    await show.click(chapterPicker)
    const chapterTwo = page.getByRole("option", { name: /Mark 2/ })
    await expect(chapterTwo).toBeVisible()
    await beat.at(0.6)
    await show.click(chapterTwo, { menu: true })
    // The picker moves the view to the chapter: its first verse comes on screen.
    await expect(
      page.locator('[data-showcase="editor.source"]').filter({ hasText: "And again he entered into Capernaum" }),
    ).toBeInViewport({ timeout: 10_000 })
  })

  await t.say("progress", async () => {
    await show.zoomTo(progress, { scale: 1.28 })
    await show.point(progress)
    await expect(progress).toContainText(/translated/)
  })

  await t.say("outro", async () => {
    await show.zoomReset({ wait: false })
  })
})
