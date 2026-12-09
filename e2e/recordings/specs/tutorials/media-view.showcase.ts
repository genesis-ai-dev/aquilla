import { expect } from "@playwright/test"
import { uploadSampleRecordings } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("media-view", async (t) => {
  const { page, show } = t
  const mediaTab = page.getByRole("tab", { name: "Media" })
  const firstTake = page.getByRole("button", { name: /^Take Play this clip/ }).first()

  await t.say("intro")

  await t.say("open", async () => {
    await show.click(mediaTab)
    await expect(firstTake).toBeVisible({ timeout: 20_000 })
  })

  await t.say("timeline", async () => {
    await t.closeUp(firstTake, async () => {
      await show.point(firstTake)
    }, 1.3)
  })

  await t.say("source", async () => {
    await show.point(page.getByText("Source text", { exact: true }).first())
  })

  await t.say("below", async () => {
    await show.point(page.getByRole("tab", { name: "Text" }).filter({ visible: true }).last())
    await show.point(page.getByRole("tab", { name: "Station" }))
  })

  await t.say("panels", async () => {
    const panels = page.getByRole("button", { name: /Panels/ }).first()
    await show.click(panels)
  })
}, { setup: uploadSampleRecordings })
