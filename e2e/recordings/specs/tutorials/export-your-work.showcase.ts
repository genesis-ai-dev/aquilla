import { expect } from "@playwright/test"
import { tutorial } from "../../tutorials/tutorial"

tutorial("export-your-work", async (t) => {
  const { page, show } = t
  const fileOptions = page.getByRole("button", { name: /^File options$/ })
  const dialog = page.getByRole("dialog", { name: "Export", exact: true })
  const exportItem = page.getByRole("menuitem", { name: /^Export$/ })

  await t.say("intro")

  await t.say("menu", async (beat) => {
    await show.click(fileOptions)
    await expect(exportItem).toBeVisible()
    // Let the open menu breathe, then smoothly scroll down to Export and click it on-screen.
    await beat.at(0.4)
    await show.click(exportItem, { menu: true })
    await expect(dialog.getByRole("heading", { name: "Export", exact: true })).toBeVisible()
  })

  // The radio's name is its label followed by its description: match the start.
  const csv = dialog.getByRole("radio", { name: /^Bilingual CSV \(\.csv\)/ }).first()
  await t.say("format", async (beat) => {
    await beat.at(0.22)
    await show.click(csv)
    await expect(csv).toBeChecked()
  })

  const exportButton = dialog.getByRole("button", { name: /^Export$/ })
  await t.say("download", async () => {
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 15_000 }),
      show.click(exportButton),
    ])
    expect(download.suggestedFilename()).toMatch(/\.csv$/)
    await expect(dialog.getByText(/Downloaded .+\.csv/i)).toBeVisible()
  })

  await t.say("outro")
})
