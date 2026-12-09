import { expect } from "@playwright/test"
import { startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("remove-someone", async (t) => {
  const { page, show } = t
  const actions = page.getByRole("button", { name: "Actions for amara.okafor" })

  await t.say("intro")

  await t.say("open", async () => {
    await show.click(actions)
  })

  await t.say("remove", async () => {
    const remove = page.getByRole("menuitem", { name: /Remove direct access/ })
    await expect(remove).toBeVisible()
    await show.click(remove)
  })

  await t.say("confirm", async () => {
    const dialog = page.getByRole("dialog")
    const understand = dialog.getByText("I understand this action.")
    await show.click(understand)
    await show.click(dialog.getByRole("button", { name: "Remove direct access" }))
    await expect(actions).toBeHidden({ timeout: 15_000 })
  })

  await t.say("more", async () => {
    await show.click(page.getByRole("button", { name: "Actions for lena.hartmann" }))
    await show.point(page.getByRole("menuitem", { name: /Revoke all access/ }))
  })
}, { setup: startOn("/project/demo-john/settings/members", (page) => page.getByRole("button", { name: "Actions for amara.okafor" }).waitFor()) })
