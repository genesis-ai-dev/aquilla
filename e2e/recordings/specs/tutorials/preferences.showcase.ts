import { expect } from "@playwright/test"
import { tutorial } from "../../tutorials/tutorial"

tutorial("preferences", async (t) => {
  const { page, show } = t
  await t.say("intro")

  await t.say("open", async () => {
    const account = page.getByRole("button", { name: /^Account menu:/ })
    await show.click(account)
    const prefs = page.getByRole("menuitem", { name: "Preferences" })
    await expect(prefs).toBeVisible()
    await show.click(prefs)
    await expect(page.getByRole("heading", { name: "Preferences" }).first()).toBeVisible()
  })

  await t.say("scope", async () => {
    await show.point(page.getByText("Personal preferences that apply to you across all projects."))
  })

  await t.say("look", async () => {
    await show.click(page.getByRole("combobox", { name: "Theme" }), { ms: 380 })
    await show.click(page.getByRole("option", { name: "Dark", exact: true }), { ms: 300 })
    await show.click(page.getByRole("combobox", { name: "App font size" }), { ms: 380 })
    await show.click(page.getByRole("option", { name: "Large", exact: true }), { ms: 300 })
  })

  await t.say("language", async () => {
    const ui = page.getByRole("combobox", { name: "UI language" })
    await show.click(ui)
    await page.keyboard.press("Escape")
  })

  await t.say("profile", async () => {
    const profile = page.getByRole("link", { name: /^Translator profile/ })
    await profile.scrollIntoViewIfNeeded()
    await show.click(profile)
    const experience = page.getByRole("textbox", { name: "Translation experience" })
    await expect(experience).toBeVisible()
    await show.click(experience)
    await experience.pressSequentially("Five years on a Gospel team", { delay: 22 })
    // Move the cursor below the text box so it does not cover the typed text.
    const box = await experience.boundingBox()
    if (box) {
      await show.point({ x: box.x + box.width * 0.8, y: box.y + box.height + 16 })
    }
  })

  await t.say("outro")
})
