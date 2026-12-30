import { expect, type Page } from "@playwright/test"
import type { Showcase } from "../../helpers/showcase"
import { DEMO_ORG, startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

/** Take the language list's own match visibly when it offers one; otherwise keep what was typed. */
async function pickSuggestion(page: Page, show: Showcase, language: string): Promise<void> {
  const option = page.getByRole("option", { name: new RegExp(`^${language}`) }).first()
  if (await option.waitFor({ state: "visible", timeout: 3_000 }).then(() => true, () => false)) {
    await show.click(option, { menu: true, ms: 420, hoverMs: 180, settleMs: 120 })
  } else {
    await page.keyboard.press("Tab")
  }
}

tutorial("create-a-project", async (t) => {
  const { page, show } = t
  await t.say("intro")

  await t.say("open", async (beat) => {
    const newProject = page.getByRole("button", { name: /New project/ }).first()
    await beat.at(0.22)
    await show.click(newProject)
    const scratch = page.getByRole("button", { name: /^Start from scratch/ })
    await expect(scratch).toBeVisible()
    await beat.at(0.62)
    await show.click(scratch, { menu: true })
  })

  await t.say("name", async () => {
    const name = page.getByRole("textbox", { name: "Project name" })
    await show.click(name, { ms: 560, hoverMs: 140, settleMs: 120 })
    await name.pressSequentially("Mark — Plainspeak Draft", { delay: 24 })
  })

  await t.say("languages", async () => {
    const source = page.getByRole("combobox", { name: "Source language" })
    await show.click(source, { ms: 440, hoverMs: 120, settleMs: 100 })
    await source.pressSequentially("English", { delay: 16 })
    await pickSuggestion(page, show, "English")
    const lane = page.getByRole("combobox", { name: "Language lanes" })
    await show.click(lane, { ms: 440, hoverMs: 120, settleMs: 100 })
    await lane.pressSequentially("Spanish", { delay: 16 })
    await pickSuggestion(page, show, "Spanish")
  })

  await t.say("delivers", async (beat) => {
    const delivers = page.getByRole("dialog").getByRole("combobox", { name: /^What .* delivers$/ }).last()
    await beat.at(0.2)
    await show.click(delivers)
    const textAndAudio = page.getByRole("option", { name: "Text and audio" })
    await expect(textAndAudio).toBeVisible()
    await beat.at(0.62)
    await show.click(textAndAudio, { menu: true })
  })

  await t.say("create", async () => {
    const create = page.getByRole("button", { name: "Create project" })
    await expect(create).toBeEnabled()
    await show.click(create)
    await expect(page.getByText(/Mark — Plainspeak Draft/).first()).toBeVisible({ timeout: 20_000 })
  })
}, { setup: startOn(`${DEMO_ORG}/projects`, (page) => page.getByRole("button", { name: /New project/ }).first().waitFor()) })
