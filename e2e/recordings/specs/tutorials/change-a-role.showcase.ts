import { expect } from "@playwright/test"
import { startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("change-a-role", async (t) => {
  const { page, show } = t
  await t.say("intro")

  await t.say("open", async () => {
    const actions = page.getByRole("button", { name: "Actions for lena.hartmann" })
    await show.click(actions)
    const change = page.getByRole("menuitem", { name: /Change role/ })
    await expect(change).toBeVisible()
    await show.click(change)
  })

  await t.say("roles", async () => {
    const role = page.getByRole("dialog").getByRole("combobox").first()
    await show.click(role)
  })

  await t.say("pick", async () => {
    await show.click(page.getByRole("option", { name: /^Contributor/ }))
  })

  await t.say("done", async () => {
    await show.click(page.getByRole("button", { name: "Save" }))
    const row = page.getByRole("row", { name: /lena\.hartmann/ })
    await expect(row.getByText("Contributor")).toBeVisible({ timeout: 15_000 })
    await show.point(row.getByText("Contributor"))
  })
}, { setup: startOn("/project/demo-john/settings/members", (page) => page.getByRole("button", { name: "Actions for lena.hartmann" }).waitFor()) })
