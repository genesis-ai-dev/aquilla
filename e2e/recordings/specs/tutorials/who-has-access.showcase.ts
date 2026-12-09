import { expect } from "@playwright/test"
import { DEMO_ORG, startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("who-has-access", async (t) => {
  const { page, show } = t
  await t.say("intro")

  await t.say("open", async () => {
    const matrix = page.getByRole("tab", { name: "Matrix" }).or(page.getByText("Matrix", { exact: true })).first()
    await show.click(matrix)
    await expect(page.getByText("amara.okafor").first()).toBeVisible()
  })

  await t.say("grid", async () => {
    await show.point(page.getByText("John — Plainspeak Draft").first())
    await show.point(page.getByText("amara.okafor").first())
  })

  await t.say("add", async () => {
    const empty = page.getByRole("row", { name: /tomas\.reyes/ }).getByText("—").last()
    await show.click(empty)
    const cancel = page.getByRole("dialog").getByRole("button", { name: /Cancel|Close/i }).first()
    if (await cancel.waitFor({ state: "visible", timeout: 3_000 }).then(() => true, () => false)) {
      await show.click(cancel)
    } else {
      await page.keyboard.press("Escape")
    }
  })

  await t.say("legend", async () => {
    const legend = page.getByRole("button", { name: "Access model legend" })
    await show.click(legend)
  })
}, { setup: startOn(`${DEMO_ORG}/members`, (page) => page.getByText("Matrix", { exact: true }).first().waitFor()) })
