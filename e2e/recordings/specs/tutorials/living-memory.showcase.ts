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
  await t.say("parts", async (beat) => {
    await beat.at(0.25)
    await show.point(parts)
  })

  const box = page.getByPlaceholder(/^For example: Plain/)
  await t.say("instructions", async (beat) => {
    await show.click(parts)
    await expect(box).toBeVisible()
    await beat.at(0.28)
    await show.click(box, { ms: 560, hoverMs: 140, settleMs: 120 })
    await box.pressSequentially(INSTRUCTIONS, { delay: 16 })
    await expect(box).toHaveValue(INSTRUCTIONS)
  })

  await t.say("saves")

  await t.say("outro", async (beat) => {
    await beat.at(0.35)
    // Return to the Living Memory overview so viewers see Instructions populated.
    await show.click(sidebarLink)
    await expect(page.getByRole("heading", { name: "Living Memory" })).toBeVisible()
  })
})
