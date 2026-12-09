import { expect } from "@playwright/test"
import { tutorial } from "../../tutorials/tutorial"

tutorial("preferences", async (t) => {
  const { page, show } = t
  await t.say("intro")

  await t.say("open", async (beat) => {
    const account = page.getByRole("button", { name: /^Account menu:/ })
    await show.click(account)
    const prefs = page.getByRole("menuitem", { name: "Preferences" })
    await expect(prefs).toBeVisible()
    // Let the account menu stay readable before clicking Preferences.
    await beat.at(0.58)
    await show.click(prefs, { menu: true })
    await expect(page.getByRole("heading", { name: "Preferences" }).first()).toBeVisible()
  })

  await t.say("scope", async () => {
    await show.point(page.getByText("Personal preferences that apply to you across all projects."))
  })

  await t.say("look", async () => {
    await show.click(page.getByRole("combobox", { name: "Theme" }), { ms: 340, hoverMs: 80, settleMs: 0 })
    const dark = page.getByRole("option", { name: "Dark", exact: true })
    await expect(dark).toBeVisible()
    await show.click(dark, { menu: true, ms: 300, hoverMs: 140, settleMs: 80 })
    await show.click(page.getByRole("combobox", { name: "App font size" }), { ms: 340, hoverMs: 80, settleMs: 0 })
    const large = page.getByRole("option", { name: "Large", exact: true })
    await expect(large).toBeVisible()
    await show.click(large, { menu: true, ms: 300, hoverMs: 140, settleMs: 80 })
  })

  await t.say("language", async (beat) => {
    const ui = page.getByRole("combobox", { name: "UI language" })
    await show.click(ui)
    await beat.at(0.65)
    await page.keyboard.press("Escape")
  })

  await t.say("profile", async (beat) => {
    const profile = page.getByRole("link", { name: /^Translator profile/ })
    await profile.scrollIntoViewIfNeeded()
    await show.click(profile)
    const experience = page.getByRole("textbox", { name: "Translation experience" })
    await expect(experience).toBeVisible()
    await beat.at(0.4)
    await show.click(experience, { ms: 540, hoverMs: 140, settleMs: 120 })
    await experience.pressSequentially("Five years on a Gospel team", { delay: 18 })
    // Move the cursor below the text box so it does not cover the typed text.
    const box = await experience.boundingBox()
    if (box) {
      await show.point({ x: box.x + box.width * 0.8, y: box.y + box.height + 16 }, { ms: 460 })
    }
  })

  await t.say("outro")
})
