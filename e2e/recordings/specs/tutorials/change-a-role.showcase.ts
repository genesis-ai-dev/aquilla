import { expect } from "@playwright/test"
import { startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("change-a-role", async (t) => {
  const { page, show } = t
  await t.say("intro")

  await t.say("open", async (beat) => {
    const actions = page.getByRole("button", { name: "Actions for lena.hartmann" })
    await beat.at(0.32)
    await show.click(actions)
    const change = page.getByRole("menuitem", { name: /Change role/ })
    await expect(change).toBeVisible()
    // Let the row action menu stay readable before clicking Change role.
    await beat.at(0.68)
    await show.click(change, { menu: true })
  })

  await t.say("roles", async (beat) => {
    await beat.at(0.22)
    const role = page.getByRole("dialog").getByRole("combobox").first()
    await show.click(role)
  })

  await t.say("pick", async (beat) => {
    await beat.at(0.22)
    await show.click(page.getByRole("option", { name: /^Contributor/ }), { menu: true })
  })

  await t.say("done", async (beat) => {
    await show.click(page.getByRole("button", { name: "Save" }))
    const row = page.getByRole("row", { name: /lena\.hartmann/ })
    await expect(row.getByText("Contributor")).toBeVisible({ timeout: 15_000 })
    await beat.at(0.6)
    await show.point(row.getByText("Contributor"))
  })
}, { setup: startOn("/project/demo-john/settings/members", (page) => page.getByRole("button", { name: "Actions for lena.hartmann" }).waitFor()) })
