import { expect } from "@playwright/test"
import { startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("add-a-language-lane", async (t) => {
  const { page, show } = t
  await t.say("intro")

  await t.say("open", async (beat) => {
    const card = page.getByText("Language lanes", { exact: true }).first()
    await card.scrollIntoViewIfNeeded()
    await beat.at(0.5)
    await show.point(card)
  })

  await t.say("add", async () => {
    const add = page.getByRole("button", { name: "Add language lane" })
    await show.click(add, { ms: 500, hoverMs: 140, settleMs: 140 })
    const language = page.getByPlaceholder(/Traditional Han/).first()
    await language.scrollIntoViewIfNeeded()
    await show.click(language, { ms: 400, hoverMs: 100, settleMs: 80 })
    await language.pressSequentially("Spanish", { delay: 18 })
    const match = page.getByRole("option", { name: /^Spanish/ }).first()
    if (await match.waitFor({ state: "visible", timeout: 2_000 }).then(() => true, () => false)) {
      await show.click(match, { menu: true, ms: 400, hoverMs: 180, settleMs: 120 })
    }
  })

  const submit = page.getByRole("button", { name: "Add language lane" }).last()
  await t.say("name", async () => {
    // Scroll the entire add-lane form (including Delivers and submit) into view.
    await submit.scrollIntoViewIfNeeded()
    const name = page.getByRole("textbox", { name: /^Name/ }).last()
    await show.point(name)
  })

  await t.say("delivers", async (beat) => {
    await submit.scrollIntoViewIfNeeded()
    const delivers = page.getByRole("combobox", { name: /^What .* delivers$/ }).last()
    await show.click(delivers)
    const textAndAudio = page.getByRole("option", { name: "Text and audio" })
    if (await textAndAudio.waitFor({ state: "visible", timeout: 3_000 }).then(() => true, () => false)) {
      await beat.at(0.42)
      await show.click(textAndAudio, { menu: true })
    } else {
      await page.keyboard.press("Escape")
    }
    await beat.at(0.74)
    await show.click(submit)
  })

  await t.say("result", async () => {
    const row = page.getByRole("button", { name: /^Rename Spanish/ })
    await expect(row).toBeVisible({ timeout: 15_000 })
    await row.scrollIntoViewIfNeeded()
    await show.point(row)
  })
}, { setup: startOn("/project/demo-john/settings/general", (page) => page.getByRole("button", { name: "Add language lane" }).waitFor()) })
