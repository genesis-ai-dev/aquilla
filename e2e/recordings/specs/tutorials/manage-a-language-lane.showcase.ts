import { expect, type Page } from "@playwright/test"
import { tutorial } from "../../tutorials/tutorial"

/** A second language lane to manage: a project's only lane can't be archived. */
async function withSpanish(page: Page): Promise<void> {
  await page.goto("/project/demo-john/settings/general")
  await page.getByRole("button", { name: "Add language lane" }).click()
  await page.getByPlaceholder(/Traditional Han/).first().fill("Spanish")
  const match = page.getByRole("option", { name: /^Spanish/ }).first()
  if (await match.waitFor({ state: "visible", timeout: 3_000 }).then(() => true, () => false)) await match.click()
  await page.getByRole("button", { name: "Add language lane" }).last().click()
  await page.getByRole("button", { name: /^Rename Spanish/ }).waitFor()
  // Scroll the Languages card into full view (heading unclipped below sticky header).
  const heading = page.getByText("Language lanes", { exact: true }).first()
  await heading.scrollIntoViewIfNeeded()
  await page.evaluate(() => window.scrollBy(0, -80))
}

tutorial("manage-a-language-lane", async (t) => {
  const { page, show } = t
  await t.say("intro")

  await t.say("rename", async (beat) => {
    const rename = page.getByRole("button", { name: /^Rename Spanish/ })
    await beat.at(0.32)
    await show.click(rename)
    const field = page.getByRole("textbox").filter({ has: page.locator(":focus") }).or(page.locator("input:focus")).first()
    await field.press("ControlOrMeta+a")
    await field.pressSequentially("Spanish (Latin America)", { delay: 22 })
    await beat.at(0.78)
    await field.press("Enter")
    await expect(page.getByRole("button", { name: /^Rename Spanish \(Latin America\)/ })).toBeVisible()
  })

  await t.say("delivers", async (beat) => {
    const delivers = page.getByRole("combobox", { name: /^What Spanish.* delivers$/ })
    await show.click(delivers)
    const textAndAudio = page.getByRole("option", { name: "Text and audio" })
    await expect(textAndAudio).toBeVisible()
    await beat.at(0.55)
    await show.click(textAndAudio, { menu: true })
  })

  await t.say("archive", async (beat) => {
    const more = page.getByRole("button", { name: /^More for Spanish/ })
    await beat.at(0.18)
    await show.click(more)
    const archive = page.getByRole("menuitem", { name: /^Archive language lane/ })
    await expect(archive).toBeVisible()
    await beat.at(0.45)
    await show.click(archive, { menu: true })
    const confirm = page.getByRole("button", { name: "Confirm archive" })
    await expect(confirm).toBeVisible()
    await beat.at(0.7)
    await show.click(confirm)
    await expect(page.getByRole("button", { name: /^Rename Spanish/ })).toBeHidden({ timeout: 15_000 })
  })

  await t.say("restore", async (beat) => {
    const archived = page.getByText(/^Archived \(1\)/)
    await show.click(archived)
    const restore = page.getByRole("button", { name: /Restore/ }).first()
    await expect(restore).toBeVisible({ timeout: 15_000 })
    await beat.at(0.55)
    await show.point(restore, { hover: true })
  })
}, { setup: withSpanish })
