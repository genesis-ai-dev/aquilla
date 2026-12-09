import { expect } from "@playwright/test"
import { startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("staff-a-lane", async (t) => {
  const { page, show } = t
  await t.say("intro")

  const french = page.getByRole("link", { name: "French", exact: true }).first()
  await t.say("open", async () => {
    await french.scrollIntoViewIfNeeded()
    // Hover the French row so its ⋯ row-actions menu reveals, then click it
    // (instead of a hidden right-click that misleads viewers).
    await show.point(french)
    await french.hover()
    const actions = page.getByRole("button", { name: /Actions for French/i }).first()
    if (await actions.waitFor({ state: "visible", timeout: 3_000 }).then(() => true, () => false)) {
      await show.click(actions)
    } else {
      await french.click({ button: "right" })
    }
    const staff = page.getByRole("menuitem", { name: /^Staff/ })
    await expect(staff).toBeVisible()
    await show.click(staff)
  })

  await t.say("search", async () => {
    const search = page.getByPlaceholder("Search org members and project invitees")
    await show.click(search)
    await search.fill("tomas")
    await show.click(page.getByText("tomas.reyes").last())
  })

  await t.say("role", async () => {
    await show.click(page.getByRole("combobox", { name: "Role" }))
    await show.click(page.getByRole("option", { name: /^Contributor/ }))
  })

  await t.say("confirm", async () => {
    const sentence = page.getByText(/French language lane only/).first()
    await show.point(sentence)
    const add = page.getByRole("button", { name: /^Add — French/ })
    await show.click(add)
    await expect(add).toBeHidden({ timeout: 15_000 })
    await page.keyboard.press("Escape")
    const people = page.getByRole("button", { name: "People on French" })
    await expect(people).toBeVisible({ timeout: 10_000 })
    await show.point(people)
  })
}, { setup: startOn("/project/demo-john", (page) => page.getByRole("button", { name: "Open project" }).waitFor()) })
