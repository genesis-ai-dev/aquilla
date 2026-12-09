import { expect } from "@playwright/test"
import { startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("staff-a-lane", async (t) => {
  const { page, show } = t
  await t.say("intro")

  const french = page.getByRole("link", { name: "French", exact: true }).first()
  await t.say("open", async (beat) => {
    await french.scrollIntoViewIfNeeded()
    // Hover the French row so its ⋯ row-actions menu reveals visibly on camera.
    await beat.at(0.22)
    await show.point(french, { hover: true })
    const actions = page.getByRole("button", { name: /Actions for French/i }).first()
    await beat.at(0.45)
    if (await actions.waitFor({ state: "visible", timeout: 3_000 }).then(() => true, () => false)) {
      await show.click(actions, { menu: true })
    } else {
      await show.click(french, { button: "right" })
    }
    const staff = page.getByRole("menuitem", { name: /^Staff/ })
    await expect(staff).toBeVisible()
    await beat.at(0.72)
    await show.click(staff, { menu: true })
  })

  await t.say("search", async (beat) => {
    const search = page.getByPlaceholder("Search org members and project invitees")
    await show.click(search, { ms: 520, hoverMs: 140, settleMs: 120 })
    await search.pressSequentially("tomas", { delay: 25 })
    const tomas = page.getByText("tomas.reyes").last()
    await expect(tomas).toBeVisible()
    await beat.at(0.58)
    await show.click(tomas, { menu: true, ms: 480, hoverMs: 220, settleMs: 160 })
  })

  await t.say("role", async (beat) => {
    await show.click(page.getByRole("combobox", { name: "Role" }), { ms: 540 })
    const contributor = page.getByRole("option", { name: /^Contributor/ })
    await expect(contributor).toBeVisible()
    await beat.at(0.45)
    await show.click(contributor, { menu: true, ms: 460, hoverMs: 240, settleMs: 160 })
  })

  await t.say("confirm", async (beat) => {
    const sentence = page.getByText(/French language lane only/).first()
    await show.point(sentence)
    await beat.at(0.35)
    const add = page.getByRole("button", { name: /^Add — French/ })
    await show.click(add)
    await expect(add).toBeHidden({ timeout: 15_000 })
    await page.keyboard.press("Escape")
    const people = page.getByRole("button", { name: "People on French" })
    await expect(people).toBeVisible({ timeout: 10_000 })
    await beat.at(0.72)
    await show.point(people, { hover: true })
  })
}, { setup: startOn("/project/demo-john", (page) => page.getByRole("button", { name: "Open project" }).waitFor()) })
