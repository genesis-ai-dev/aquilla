import { expect, type Page } from "@playwright/test"
import { startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

/**
 * Rewrite loopback invite URLs (http://127.0.0.1:6173/join/...) to the
 * production origin (https://aquilla.app/join/...) before they paint, so the
 * tutorial video never leaks a localhost address.
 */
async function maskLoopbackInviteUrls(page: Page): Promise<void> {
  await page.evaluate(() => {
    const LOCAL_JOIN = /https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/join\//g
    const scrub = () => {
      for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
        if (LOCAL_JOIN.test(el.value)) {
          el.value = el.value.replace(LOCAL_JOIN, "https://aquilla.app/join/")
        }
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent && LOCAL_JOIN.test(node.textContent)) {
          node.textContent = node.textContent.replace(LOCAL_JOIN, "https://aquilla.app/join/")
        }
      }
    }
    scrub()
    new MutationObserver(scrub).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    })
  })
}

tutorial("invite-people", async (t) => {
  const { page, show } = t
  await maskLoopbackInviteUrls(page)

  const addMember = page.getByRole("button", { name: "Add a member" })
  await t.say("intro")

  await t.say("open", async () => {
    await show.click(addMember)
  })

  await t.say("add", async () => {
    const username = page.getByPlaceholder("Aquilla username")
    await show.click(username)
    await username.pressSequentially("tomas", { delay: 40 })
    const match = page.getByRole("checkbox", { name: /tomas\.reyes/ }).or(page.getByText("tomas.reyes")).first()
    await show.click(match)
    // Close the suggestions, which cover the Add button.
    await show.click(page.getByRole("dialog").getByText(/^Grant access from your organization/))
  })

  await t.say("lanes", async () => {
    await show.point(page.getByText("Only selected language lanes"))
    const sentence = page.getByText(/will join as a Contributor on John — Plainspeak Draft/).first()
    await t.closeUp(sentence, async () => {
      await show.point(sentence)
    }, 1.3)
    const add = page.getByRole("button", { name: /^Add — / })
    await show.click(add, { ms: 380 })
    await expect(page.getByRole("cell", { name: /tomas\.reyes/ }).or(page.getByText("tomas.reyes")).first()).toBeVisible({ timeout: 15_000 })
  })

  await t.say("link", async () => {
    await show.click(addMember)
    const linkTab = page.getByRole("tab", { name: "Invite link" })
    await show.click(linkTab)
    await show.point(page.getByText("Link expires"))
    const create = page.getByRole("button", { name: /^Create invite link/ })
    await show.click(create)
    await expect(page.locator("input[readonly]").or(page.getByText(/https:\/\/aquilla\.app\/join\//)).first()).toBeVisible({ timeout: 10_000 })
  })

  await t.say("cap", async () => {
    const copy = page.getByRole("button", { name: /Copy/i }).first()
    if (await copy.isVisible().catch(() => false)) {
      await show.point(copy)
    }
  })
}, { setup: startOn("/project/demo-john/settings/members", (page) => page.getByRole("button", { name: "Add a member" }).waitFor()) })
