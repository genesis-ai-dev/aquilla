import { expect } from "@playwright/test"
import { tutorial } from "../../tutorials/tutorial"

tutorial("add-a-rule", async (t) => {
  const { page, show } = t

  await t.say("intro")

  await t.say("add", async () => {
    await show.click(page.getByText("Living Memory", { exact: true }).first())
    await show.click(page.getByText("Checks", { exact: true }).first())
    const add = page.getByRole("button", { name: "Add check" }).first()
    await show.click(add)
  })

  // A team that says "Verbe" for the Word, not "Parole".
  await t.say("write", async () => {
    await show.click(page.getByRole("dialog", { name: "Add a check" }).getByText("Write a check").first())
    const d = page.getByRole("dialog", { name: "Create translation rule" })
    await expect(d).toBeVisible()
    const name = d.getByLabel("Rule name")
    await show.click(name)
    await name.fill("Say Verbe, not Parole")
    const pattern = d.getByRole("textbox", { name: "Pattern" })
    await pattern.fill("Parole")
    await show.click(d.getByRole("button", { name: "Add autofix (optional)" }))
    await d.locator("#re-af-pattern").fill("Parole")
    await d.getByRole("textbox", { name: "Replace with" }).fill("Verbe")
    await show.click(d.getByRole("button", { name: "Create rule" }))
    await expect(d).toBeHidden()
  })

  // Back in the editor, the rule marks the word in verse 1.
  const toastTitle = page.getByRole("button", { name: "Say Verbe, not Parole" }).last()
  await t.say("flag", async () => {
    await show.click(page.getByText("John 1", { exact: true }).first())
    const marked = page.locator('[data-cell-type="target"]').getByRole("button", { name: "Parole" }).first()
    await expect(marked).toBeVisible({ timeout: 15_000 })
    await show.click(marked)
    await expect(toastTitle).toBeVisible()
  })

  // The rule's own panel: every line that breaks it, and every line that keeps it.
  await t.say("panel", async () => {
    await show.click(toastTitle)
    const breaking = page.getByText(/^Breaking this rule/)
    await expect(breaking).toBeVisible()
    await show.point(breaking)
  })

  await t.say("fix", async () => {
    const fixAll = page.getByRole("button", { name: "Try to fix all" })
    await expect(fixAll).toBeEnabled()
    await show.click(fixAll)
    await expect(page.getByText(/^1 preview ready/)).toBeVisible({ timeout: 15_000 })
    const apply = page.getByRole("button", { name: /^Apply 1 selected/ })
    await expect(apply).toBeVisible()
    await show.click(apply)
    await expect(page.locator('[data-cell-type="target"]').first()).toContainText("Verbe", { timeout: 15_000 })
  })
})
