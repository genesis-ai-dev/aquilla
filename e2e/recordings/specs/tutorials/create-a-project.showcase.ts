import { expect, type Page } from "@playwright/test"
import { DEMO_ORG, startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

/** Take the language list's own match when it offers one; otherwise keep what was typed. */
async function pickSuggestion(page: Page, language: string): Promise<void> {
  const option = page.getByRole("option", { name: new RegExp(`^${language}`) }).first()
  if (await option.waitFor({ state: "visible", timeout: 3_000 }).then(() => true, () => false)) await option.click()
  else await page.keyboard.press("Tab")
}

tutorial("create-a-project", async (t) => {
  const { page, show } = t
  await t.say("intro")

  await t.say("open", async () => {
    const newProject = page.getByRole("button", { name: /New project/ }).first()
    await show.click(newProject)
    const scratch = page.getByRole("button", { name: /^Start from scratch/ })
    await expect(scratch).toBeVisible()
    await show.click(scratch)
  })

  await t.say("name", async () => {
    const name = page.getByRole("textbox", { name: "Project name" })
    await show.click(name)
    await name.pressSequentially("Mark — Plainspeak Draft", { delay: 28 })
  })

  await t.say("languages", async () => {
    const source = page.getByRole("combobox", { name: "Source language" })
    await show.click(source)
    await source.pressSequentially("English", { delay: 35 })
    await pickSuggestion(page, "English")
    const lane = page.getByRole("combobox", { name: "Language lanes" })
    await show.click(lane)
    await lane.pressSequentially("Spanish", { delay: 35 })
    await pickSuggestion(page, "Spanish")
  })

  await t.say("delivers", async () => {
    const delivers = page.getByRole("dialog").getByRole("combobox", { name: /^What .* delivers$/ }).last()
    await show.click(delivers)
    await show.click(page.getByRole("option", { name: "Text and audio" }))
  })

  await t.say("create", async () => {
    const create = page.getByRole("button", { name: "Create project" })
    await expect(create).toBeEnabled()
    await show.click(create)
    await expect(page.getByText(/Mark — Plainspeak Draft/).first()).toBeVisible({ timeout: 20_000 })
  })
}, { setup: startOn(`${DEMO_ORG}/projects`, (page) => page.getByRole("button", { name: /New project/ }).first().waitFor()) })
