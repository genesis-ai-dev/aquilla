import { expect } from "@playwright/test"
import { tutorial } from "../../tutorials/tutorial"

const INSTRUCTIONS =
  "Plain, everyday French for young adults. Keep names as they appear in the Louis Segond Bible. Prefer short sentences."

tutorial("living-memory", async (t) => {
  const { page, show } = t
  const sidebarLink = page.getByRole("link", { name: "Living Memory" }).or(page.getByRole("button", { name: "Living Memory" })).first()

  await t.say("intro")

  await t.say("open", async () => {
    await show.click(sidebarLink)
    await expect(page.getByRole("heading", { name: "Living Memory" })).toBeVisible()
  })

  const parts = page.getByText("Instructions", { exact: true }).first()
  await t.say("parts", async () => {
    await show.point(parts)
  })

  const box = page.getByPlaceholder(/^For example: Plain/)
  await t.say("instructions", async () => {
    await show.click(parts)
    await expect(box).toBeVisible()
    await show.click(box)
    await box.pressSequentially(INSTRUCTIONS, { delay: 18 })
    await expect(box).toHaveValue(INSTRUCTIONS)
  })

  await t.say("saves")

  await t.say("outro", async () => {
    // Return to the Living Memory overview so viewers see Instructions populated.
    await show.click(sidebarLink)
    await expect(page.getByRole("heading", { name: "Living Memory" })).toBeVisible()
  })
})
