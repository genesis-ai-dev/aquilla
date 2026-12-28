import { expect } from "@playwright/test"
import { HELP_SITE, serveHelpSite } from "../../tutorials/help-site"
import { tutorial } from "../../tutorials/tutorial"

const QUESTION = "How do I invite my team?"

tutorial("find-help", async (t) => {
  const { page, show } = t
  await serveHelpSite(page.context())
  const appUrl = page.url()
  const helpMenu = page.getByRole("button", { name: "Help & community" }).filter({ visible: true }).first()
  const helpItem = page.getByRole("menuitem", { name: "Help", exact: true })

  await t.say("intro")

  await t.say("menu", async (beat) => {
    await show.click(helpMenu)
    await expect(helpItem).toBeVisible()
    await beat.at(0.62)
    await show.point(helpItem, { hover: true })
  })

  await t.say("opens", async () => {
    // The Help link opens a new tab. A take films one tab, so this tab goes to
    // the address the new one opened, which looks the same on screen.
    const newTab = page.context().waitForEvent("page")
    await show.click(helpItem, { menu: true, ms: 420, hoverMs: 140 })
    const tab = await newTab
    await tab.waitForURL((url) => url.href.startsWith(HELP_SITE))
    const opened = tab.url()
    await tab.close()
    await page.goto(opened)
    await expect(page.getByRole("heading", { name: "How can we help?" })).toBeVisible()
  })

  await t.say("ask", async () => {
    const ask = page.getByRole("textbox", { name: "Ask about Aquilla" })
    await show.click(ask)
    await ask.pressSequentially(QUESTION, { delay: 26 })
    await expect(ask).toHaveValue(QUESTION)
  })

  await t.say("browse", async (beat) => {
    await show.click(page.getByRole("link", { name: "Browse the guides" }))
    const guide = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Your first project" })
    await expect(guide).toBeVisible()
    await beat.at(0.55)
    await show.point(guide)
  })

  await t.say("search", async () => {
    const search = page.getByRole("button", { name: "Search" })
    await show.click(search)
    const results = page.getByRole("dialog")
    await page.keyboard.type("export", { delay: 45 })
    await expect(results.getByText(/results for export/)).toBeVisible({ timeout: 10_000 })
    await expect(results.getByText("Exporting your work").first()).toBeVisible()
  })

  await t.say("outro", async (beat) => {
    await page.keyboard.press("Escape")
    await page.goto(appUrl)
    await page.locator('[data-showcase="editor.source"]').first().waitFor({ state: "visible", timeout: 30_000 })
    await beat.at(0.5)
    await show.point(helpMenu, { hover: true })
  })
})
