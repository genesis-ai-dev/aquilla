import { expect } from "@playwright/test"
import { PSALM_1 } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("import-a-file", async (t) => {
  const { page, show } = t
  const importButton = page.getByRole("button", { name: /^Import$/ }).first()
  const dialog = page.getByRole("dialog", { name: "Import" })

  await t.say("intro")

  await t.say("open", async () => {
    await show.click(importButton)
    await expect(dialog.getByText("What are you importing?")).toBeVisible()
  })

  await t.say("choose", async (beat) => {
    const newSource = dialog.getByRole("radio", { name: "New source text" })
    const upload = dialog.getByRole("button", { name: /^Upload files/ })
    await show.point(newSource, { hover: true })
    await beat.at(0.48)
    await show.click(upload)
  })

  await t.say("formats", async () => {
    const formats = page.getByText(/^Scripture — USFM/)
    await expect(formats).toBeVisible()
    await show.point(formats)
  })

  const confirm = page.getByRole("button", { name: /Confirm import/i })
  await t.say("preview", async () => {
    const picker = page.waitForEvent("filechooser")
    await show.click(page.getByRole("button", { name: "Choose files" }))
    await (await picker).setFiles(PSALM_1)
    await expect(confirm).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(/Blessed is the man/).first()).toBeVisible()
    await expect(page.getByText(/Structure problems found in this file/)).toBeHidden()
  })

  await t.say("confirm", async () => {
    await show.click(confirm)
    await expect(dialog).toBeHidden({ timeout: 30_000 })
    await expect(page.getByText(/Psalm/).first()).toBeVisible({ timeout: 20_000 })
  })
})
